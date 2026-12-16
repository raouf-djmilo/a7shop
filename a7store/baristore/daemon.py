"""A7Pass Invisible Daemon (`a7store daemon <token> [edge_url]`):

Runs A7Store silently in the background behind Telegram on iOS 27:
1. Verifies one-time device pairing + Apple ID/certificate setup; if incomplete,
   reports `needs_setup` to the Cloudflare R2 relay and hands control back to the
   local A7Store setup page (no infinite `tg://` bounce loop).
2. Activates silent audio keep-alive (`awake.hold()`) in the foreground for ~0.35 s
   so iOS grants AVAudioSession cleanly, then snaps straight back into the open
   Telegram Mini App via `ashell.open_url("tg://")`.
3. Checks Wi-Fi (`netinfo.wifi_joined`) and Clash Mi loopback (`10.7.0.1`) explicitly
   and surfaces clear `wifi_required` / `vpn_required` diagnostics inside the Mini App.
4. Polls Cloudflare R2 relay (`/bridge/session/<token>/next`) every 2.5 s and pushes
   throttled progress updates (stage changes or >=15% deltas + 12 s heartbeat).
5. Auto-shuts down after 10 minutes of idle time (or on `stop` command), releasing
   silent audio and deleting session files from Cloudflare R2 cleanly.
"""

import json
import math
import time
import urllib.error
import urllib.request

from . import VERSION, ashell, awake, held, install, texts
from .device import session as session_mod
from .log import line as log
from .pairing import netinfo

DEFAULT_EDGE_URL = "https://a7shop-edge-worker.a7flowdzd.workers.dev"
POLL_INTERVAL = 2.5
HEARTBEAT_INTERVAL = 12.0
IDLE_TIMEOUT = 600.0
PCT_STEP_THRESHOLD = 15

NEEDS_SETUP = 76


def _http_json(method, url, payload=None, timeout=8):
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    headers = {
        "User-Agent": "A7Store-Daemon/%s" % VERSION,
        "Accept": "application/json",
    }
    if data is not None:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read()
            return resp.status, json.loads(raw.decode("utf-8")) if raw else {}
    except urllib.error.HTTPError as e:
        return e.code, {}
    except Exception as e:
        log("daemon: http %s %s failed: %s" % (method, url, e))
        return 0, {}


def _check_network():
    """Explicitly check Wi-Fi first, then Clash Mi 10.7.0.1 loopback tunnel."""
    if netinfo.wifi_joined() is False:
        return (
            False,
            False,
            "wifi_required",
            "Connect to Wi-Fi — iOS requires Wi-Fi for PC-free installs (LTE/mobile data is not supported).",
        )
    why = session_mod.route(airplane=False)
    if why is None:
        return True, True, None, None
    lower = str(why).lower()
    if "wi-fi" in lower or "wifi" in lower:
        return (
            False,
            False,
            "wifi_required",
            "Connect to Wi-Fi — iOS requires Wi-Fi for PC-free installs.",
        )
    return (
        True,
        False,
        "vpn_required",
        "Clash Mi loopback VPN is not connected. Enable Clash Mi and tap Reconnect.",
    )


def _serialize_installed():
    now = time.time()
    out = []
    for e in install.installed():
        expires = int(e.expires or 0)
        days_left = max(0, int(math.ceil((expires - now) / 86400.0))) if expires > now else 0
        out.append({
            "bundleId": e.bundle_id,
            "originalId": e.original_id,
            "name": e.name or e.original_id,
            "version": e.version or "",
            "expires": expires,
            "daysLeft": days_left,
            "iconUrl": e.icon_url if str(e.icon_url or "").startswith(("https://", "http://")) else "",
        })
    return out


def _task_phase(step_text):
    text = str(step_text or "").strip().lower()
    if not text:
        return ""
    for word in ("downloading", "signing", "sending", "installing", "refreshing", "deleting", "pairing"):
        if word in text:
            return word
    return text.split(" ", 1)[0]


def _serialize_task(task, active_cmd_id):
    if not task:
        return None
    step = texts.tr(task.get("step") or "")
    error = texts.tr(task.get("error") or "")
    return {
        "commandId": active_cmd_id,
        "title": texts.tr(task.get("title") or ""),
        "step": step,
        "progress": task.get("progress"),
        "done": bool(task.get("done")),
        "error": error or None,
    }


def run_daemon(token, edge_url=DEFAULT_EDGE_URL, progress_cb=None):
    """Run the invisible background daemon. Returns NEEDS_SETUP if pairing/Apple ID is incomplete."""
    from . import app as app_mod

    clean_token = str(token or "").strip()
    if len(clean_token) < 24:
        return 1

    base = str(edge_url or DEFAULT_EDGE_URL).strip().rstrip("/")
    state_url = "%s/bridge/session/%s/state" % (base, clean_token)
    next_url = "%s/bridge/session/%s/next" % (base, clean_token)
    cleanup_url = "%s/bridge/session/%s" % (base, clean_token)

    store = app_mod.App()
    snap = store.snapshot()
    setup = snap.get("setup") or {}

    # 1. Check one-time Pairing + Apple ID / Certificate setup BEFORE bouncing to tg://
    if not store.ready_for_install():
        wifi_ok, vpn_ok, net_code, net_msg = _check_network()
        _http_json("POST", state_url, {
            "status": "needs_setup",
            "version": VERSION,
            "paired": bool(setup.get("paired")),
            "signedIn": bool(setup.get("signed_in") or setup.get("enterprise")),
            "deviceName": setup.get("device_name") or "",
            "appleEmail": setup.get("email") or "",
            "wifiOk": wifi_ok,
            "vpnOk": vpn_ok,
            "networkError": net_code,
            "networkMessage": net_msg,
            "installedApps": _serialize_installed(),
            "task": None,
        })
        log("daemon: setup incomplete (paired=%s signed_in=%s); opening local setup UI" % (
            setup.get("paired"), setup.get("signed_in"),
        ))
        return NEEDS_SETUP

    # 2. Activate silent AVAudioEngine keep-alive WHILE a-Shell is still in foreground (~0.35s)
    held.start()
    release_audio = awake.hold()
    time.sleep(0.35)

    wifi_ok, vpn_ok, net_code, net_msg = _check_network()
    active_cmd_id = None
    last_activity = time.monotonic()
    last_sent_at = 0.0
    last_phase = ""
    last_pct = -100
    last_done = None
    last_err = None
    custom_task = None

    def publish_state(status_str="online", force=False):
        nonlocal last_sent_at, last_phase, last_pct, last_done, last_err
        now = time.monotonic()
        cur_snap = store.snapshot()
        cur_setup = cur_snap.get("setup") or {}
        raw_task = custom_task if custom_task is not None else cur_snap.get("task")
        task_obj = _serialize_task(raw_task, active_cmd_id)

        phase = _task_phase(task_obj["step"]) if task_obj else ""
        pct = task_obj["progress"] if (task_obj and isinstance(task_obj.get("progress"), int)) else -1
        done = task_obj["done"] if task_obj else None
        err = task_obj["error"] if task_obj else None

        should_send = force or (now - last_sent_at >= HEARTBEAT_INTERVAL)
        if not should_send and task_obj:
            if phase != last_phase or done != last_done or err != last_err:
                should_send = True
            elif pct >= 0 and abs(pct - last_pct) >= PCT_STEP_THRESHOLD:
                should_send = True

        if not should_send:
            return

        payload = {
            "status": status_str,
            "version": VERSION,
            "paired": bool(cur_setup.get("paired")),
            "signedIn": bool(cur_setup.get("signed_in") or cur_setup.get("enterprise")),
            "deviceName": cur_setup.get("device_name") or "",
            "appleEmail": cur_setup.get("email") or "",
            "wifiOk": wifi_ok,
            "vpnOk": vpn_ok,
            "networkError": net_code,
            "networkMessage": net_msg,
            "installedApps": _serialize_installed(),
            "task": task_obj,
            "idleRemainingSec": max(0, int(IDLE_TIMEOUT - (now - last_activity))),
        }
        _http_json("POST", state_url, payload)
        last_sent_at = now
        last_phase = phase
        last_pct = pct
        last_done = done
        last_err = err

    try:
        publish_state("online", force=True)

        # 3. Snap straight back into the open Telegram Mini App without reloading it!
        log("daemon: silent audio active; returning to Telegram via tg://")
        ashell.open_url("tg://")

        # 4. Main R2 polling & throttled task reporting loop
        while True:
            now = time.monotonic()
            if not store.busy() and (now - last_activity >= IDLE_TIMEOUT):
                log("daemon: 10m idle timeout reached; shutting down cleanly")
                break

            if progress_cb is not None:
                snap_task = store.snapshot().get("task")
                progress_cb(
                    snap_task
                    if snap_task
                    else {"title": "A7Pass Engine Active", "step": "Listening for @A7Pass_bot"}
                )

            # If a task is running, report throttled updates without hammering R2
            if store.busy():
                last_activity = now
                publish_state("busy", force=False)
                time.sleep(POLL_INTERVAL)
                continue

            # If a previously running task just completed, force-publish final result + fresh installedApps
            cur_task = store.snapshot().get("task")
            if cur_task and cur_task.get("done") and last_done is not True:
                publish_state("online", force=True)

            # Poll for next remote command from Telegram Mini App
            code, res = _http_json("GET", next_url, timeout=8)
            if code == 200 and res.get("hasCommand") and isinstance(res.get("command"), dict):
                cmd = res["command"]
                action = str(cmd.get("action") or "").strip()
                active_cmd_id = str(cmd.get("id") or "")
                last_activity = time.monotonic()
                custom_task = None
                log("daemon: received command action=%s id=%s" % (action, active_cmd_id))

                if action == "stop":
                    break

                if action == "ping":
                    wifi_ok, vpn_ok, net_code, net_msg = _check_network()
                    publish_state("online", force=True)
                    time.sleep(POLL_INTERVAL)
                    continue

                # Re-check Wi-Fi & Clash Mi VPN right before any device operation
                wifi_ok, vpn_ok, net_code, net_msg = _check_network()
                if net_code is not None:
                    custom_task = {
                        "title": "Connection Check Failed",
                        "step": "",
                        "progress": None,
                        "done": True,
                        "error": net_msg,
                    }
                    publish_state("online", force=True)
                    time.sleep(POLL_INTERVAL)
                    continue

                if action == "install_url":
                    ipa_url = str(cmd.get("url") or "").strip()
                    app_name = str(cmd.get("name") or "App").strip() or "App"
                    if not ipa_url.startswith("https://"):
                        custom_task = {
                            "title": "Couldn't install %s" % app_name,
                            "step": "",
                            "progress": None,
                            "done": True,
                            "error": "Direct IPA URL must start with https://",
                        }
                        publish_state("online", force=True)
                    else:
                        last_done = False
                        store.spawn(
                            "Installing %s" % app_name,
                            {"action": "install_url", "url": ipa_url, "name": app_name},
                            lambda a, u=ipa_url: a.install_url(u),
                        )
                        publish_state("busy", force=True)

                elif action == "refresh_all":
                    last_done = False
                    store.spawn(
                        "Refreshing all apps",
                        {"action": "refresh_all"},
                        lambda a: a.refresh_all(),
                    )
                    publish_state("busy", force=True)

                elif action == "delete":
                    bid = str(cmd.get("bundleId") or "").strip()
                    app_name = str(cmd.get("name") or bid).strip() or "App"
                    if bid:
                        last_done = False
                        store.spawn(
                            "Deleting %s" % app_name,
                            {"action": "delete", "bundle_id": bid, "name": app_name},
                            lambda a, b=bid: a.delete_app(b),
                        )
                        publish_state("busy", force=True)
            else:
                # Heartbeat every 12s while idle so Mini App knows daemon is alive
                publish_state("online", force=False)

            time.sleep(POLL_INTERVAL)
    except KeyboardInterrupt:
        pass
    finally:
        # 5. Always release silent audio and wipe session objects from Cloudflare R2
        try:
            release_audio()
        except Exception:
            pass
        try:
            store._drop_session(wait=False)
        except Exception:
            pass
        try:
            held.stop()
        except Exception:
            pass
        _http_json("DELETE", cleanup_url, timeout=6)
        log("daemon: stopped cleanly and cleaned R2 session")

    return 0
