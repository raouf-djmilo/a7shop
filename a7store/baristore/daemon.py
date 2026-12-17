"""A7Pass On-Demand Task Runner (`a7store daemon <token> [edge_url]`):

Executes ONE requested A7Pass action cleanly per Shortcut invocation (sync,
install_url, refresh_all, or delete), reports monotonic progress to both iOS
Live Activity (`Progress`) and Cloudflare R2 (`/bridge/session/:token/state`),
persists the final result + installed apps list (`status: "idle"`), and exits
cleanly with code 0 (`100%`) — eliminating Apple Shortcuts `timeout` errors and
`Another long command is already running` locks.
"""

import json
import math
import threading
import time
import urllib.error
import urllib.request

from . import VERSION, awake, held, install, lcapps, lcpatcher, texts
from .log import line as log
from .pairing import netinfo

DEFAULT_EDGE_URL = "https://a7shop-edge-worker.a7flowdzd.workers.dev"
UA = (
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) "
    "AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1"
)
HEARTBEAT_INTERVAL = 3.5
QUESTION_POLL_INTERVAL = 1.5
QUESTION_TIMEOUT = 45.0
PCT_STEP_THRESHOLD = 8

NEEDS_SETUP = 76


def _http_json(method, url, payload=None, timeout=6):
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    headers = {
        "User-Agent": UA,
        "Accept": "*/*",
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
        log("runner: http %s %s failed: %s" % (method, url, e))
        return 0, {}


def _check_network(wait_vpn=True):
    """Check Wi-Fi first, then Clash Mi 10.7.0.1 loopback tunnel."""
    from .device import session as session_mod

    if netinfo.wifi_joined() is False:
        return (
            False,
            False,
            "wifi_required",
            "Connect to Wi-Fi — iOS requires Wi-Fi for PC-free installs (mobile data is not supported).",
        )
    if not wait_vpn:
        if session_mod.looped(0.45):
            return True, True, None, None
        return True, False, "vpn_required", "Enable Clash Mi loopback VPN and retry."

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
        "Clash Mi loopback VPN is not connected. Enable Clash Mi and retry.",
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


def _serialize_device_apps(store):
    """Return user apps installed on the iPhone (App Store + sideloaded)."""
    with store.lock:
        raw = list(store.i.get("device_apps") or [])
    out = []
    seen = set()
    for d in raw:
        if not isinstance(d, dict):
            continue
        bid = str(d.get("bundle_id") or "").strip()
        if not bid or bid in seen:
            continue
        seen.add(bid)
        out.append({
            "bundleId": bid,
            "name": str(d.get("name") or bid).strip(),
            "version": str(d.get("version") or "").strip(),
        })
    return out


def _serialize_livecontainer(store):
    """Return LiveContainer presence & guest apps cached on the iPhone."""
    with store.lock:
        dev_apps = list(store.i.get("device_apps") or [])
        raw_lc = store.i.get("lc_apps")
    lc_bid = lcpatcher.find_livecontainer_bundle_id(dev_apps)
    guest_apps = []
    if isinstance(raw_lc, dict) and isinstance(raw_lc.get("apps"), list):
        for a in raw_lc["apps"]:
            if not isinstance(a, dict):
                continue
            bid = str(a.get("bundle_id") or "").strip()
            folder = str(a.get("folder") or "").strip()
            if not bid or not folder:
                continue
            guest_apps.append({
                "folder": folder,
                "bundleId": bid,
                "name": str(a.get("name") or bid).strip(),
                "version": str(a.get("version") or "").strip(),
            })
    return bool(lc_bid), lc_bid or "", guest_apps


def _refresh_device_apps(store):
    """Refresh installed user apps (and LiveContainer guest apps if present)."""
    from .device import services
    try:
        store.load_device_apps()
        with store.lock:
            dev_apps = list(store.i.get("device_apps") or [])
        lc_bid = lcpatcher.find_livecontainer_bundle_id(dev_apps)
        if lc_bid:
            try:
                afc = services.app_container(store.device(), lc_bid, False)
                try:
                    guest = lcapps.read(afc)
                    lcapps.save(lc_bid, guest)
                    with store.lock:
                        store.i["lc_apps"] = {"lc": lc_bid, "apps": guest}
                finally:
                    afc.close()
            except Exception as lc_exc:
                log("runner: LiveContainer guest scan skipped: %s" % lc_exc)
    except Exception as exc:
        log("runner: device app scan skipped: %s" % exc)
    finally:
        try:
            store._drop_session(wait=False)
        except Exception:
            pass


def _task_phase(step_text):
    text = str(step_text or "").strip().lower()
    if not text:
        return ""
    for word in ("downloading", "signing", "sending", "installing", "refreshing", "deleting", "pairing"):
        if word in text:
            return word
    return text.split(" ", 1)[0]


def _serialize_task(task, cmd_id):
    if not task:
        return None
    step = texts.tr(task.get("step") or "")
    error = texts.tr(task.get("error") or "")
    return {
        "commandId": cmd_id,
        "title": texts.tr(task.get("title") or ""),
        "step": step,
        "progress": task.get("progress"),
        "done": bool(task.get("done")),
        "error": error or None,
    }


def _serialize_question(q):
    if not isinstance(q, dict) or "id" not in q:
        return None
    return {
        "id": q.get("id"),
        "kind": q.get("kind") or "choice",
        "title": texts.tr(q.get("title") or "Confirmation needed"),
        "message": texts.tr(q.get("message") or ""),
        "options": [texts.tr(opt) for opt in (q.get("options") or [])],
    }


def _tick(progress_cb, task_obj, final=False):
    if progress_cb is None:
        return
    try:
        progress_cb(task_obj, final=final)
    except TypeError:
        progress_cb(task_obj)


def run_daemon(token, edge_url=DEFAULT_EDGE_URL, progress_cb=None, initial_cmd=None):
    """Run one requested A7Pass action cleanly to completion and exit 0."""
    from . import app as app_mod

    clean_token = str(token or "").strip()
    if len(clean_token) < 24:
        return 1

    base = str(edge_url or DEFAULT_EDGE_URL).strip().rstrip("/")
    state_url = "%s/bridge/session/%s/state" % (base, clean_token)
    next_url = "%s/bridge/session/%s/next" % (base, clean_token)

    store = app_mod.App()
    with store.lock:
        store.i["task"] = None
        store.i["question"] = None
        setup = dict(store.i.get("setup") or {})

    # 1. Check one-time Pairing + Apple ID / Certificate setup
    if not store.ready_for_install():
        wifi_ok = netinfo.wifi_joined() is not False
        _http_json("POST", state_url, {
            "status": "needs_setup",
            "version": VERSION,
            "paired": bool(setup.get("paired")),
            "signedIn": bool(setup.get("signed_in") or setup.get("enterprise")),
            "deviceName": setup.get("device_name") or "",
            "appleEmail": setup.get("email") or "",
            "wifiOk": wifi_ok,
            "vpnOk": False,
            "networkError": None if wifi_ok else "wifi_required",
            "networkMessage": None if wifi_ok else "Connect to Wi-Fi — iOS requires Wi-Fi for PC-free installs.",
            "installedApps": _serialize_installed(),
            "deviceApps": _serialize_device_apps(store),
            "lastSyncAt": int(time.time() * 1000),
            "task": None,
            "question": None,
        })
        log("runner: setup incomplete (paired=%s signed_in=%s); opening local setup UI" % (
            setup.get("paired"), setup.get("signed_in"),
        ))
        _tick(progress_cb, {"title": "Setup needed", "step": "Open A7Store to finish setup"}, final=True)
        return NEEDS_SETUP

    # 2. Resolve the exact command (embedded in boot.py or queued in R2)
    cmd = initial_cmd if isinstance(initial_cmd, dict) and initial_cmd.get("action") else None
    if cmd is None:
        code, res = _http_json("GET", next_url, timeout=6)
        if code == 200 and res.get("hasCommand") and isinstance(res.get("command"), dict):
            cmd = res["command"]

    action = str((cmd or {}).get("action") or "sync").strip()
    cmd_id = str((cmd or {}).get("id") or ("sync-%d" % int(time.time() * 1000)))
    if action == "stop":
        _http_json("POST", state_url, {
            "status": "idle",
            "version": VERSION,
            "paired": True,
            "signedIn": True,
            "deviceName": setup.get("device_name") or "",
            "appleEmail": setup.get("email") or "",
            "installedApps": _serialize_installed(),
            "deviceApps": _serialize_device_apps(store),
            "lastSyncAt": int(time.time() * 1000),
            "task": None,
            "question": None,
        })
        _tick(progress_cb, {"title": "Stopped", "step": "Stopped"}, final=True)
        return 0

    # 3. Fast Sync / Device Check + Installed iPhone Apps Scan
    if action in ("sync", "ping"):
        _tick(progress_cb, {"title": "Syncing device...", "step": "Checking Wi-Fi & scanning installed apps..."})
        wifi_ok, vpn_ok, net_code, net_msg = _check_network(wait_vpn=True)
        if net_code is None:
            _refresh_device_apps(store)
        device_apps = _serialize_device_apps(store)
        lc_installed, lc_bid, lc_apps = _serialize_livecontainer(store)
        sync_task = {
            "commandId": cmd_id,
            "title": "Device Synced" if net_code is None else "Connection Check Failed",
            "step": ("Ready • %d iPhone apps detected" % len(device_apps)) if net_code is None else "",
            "progress": 100 if net_code is None else None,
            "done": True,
            "error": net_msg if net_code is not None else None,
        }
        _http_json("POST", state_url, {
            "status": "idle",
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
            "deviceApps": device_apps,
            "liveContainerInstalled": lc_installed,
            "liveContainerBundleId": lc_bid,
            "lcApps": lc_apps,
            "lastSyncAt": int(time.time() * 1000),
            "task": sync_task,
            "question": None,
        })
        _tick(progress_cb, {"title": sync_task["title"], "step": sync_task["step"] or net_msg or "Synced"}, final=True)
        return 0

    # 4. Execute one device task (`install_url`, `lc_patch_app`, `refresh_all`, `delete`) with live progress
    action_title = "Working..."
    if action == "install_url":
        app_name = str(cmd.get("name") or "App").strip() or "App"
        action_title = "Installing %s" % app_name
    elif action == "lc_patch_app":
        app_name = str(cmd.get("customName") or cmd.get("name") or "App").strip() or "App"
        action_title = "Patching %s in LiveContainer" % app_name
    elif action == "refresh_all":
        action_title = "Refreshing all apps"
    elif action == "delete":
        app_name = str(cmd.get("name") or cmd.get("bundleId") or "App").strip() or "App"
        action_title = "Deleting %s" % app_name

    # Publish initial `running` state immediately so Mini App transitions truthfully
    _http_json("POST", state_url, {
        "status": "running",
        "version": VERSION,
        "paired": bool(setup.get("paired")),
        "signedIn": bool(setup.get("signed_in") or setup.get("enterprise")),
        "deviceName": setup.get("device_name") or "",
        "appleEmail": setup.get("email") or "",
        "wifiOk": netinfo.wifi_joined() is not False,
        "vpnOk": True,
        "networkError": None,
        "networkMessage": None,
        "installedApps": _serialize_installed(),
        "deviceApps": _serialize_device_apps(store),
        "lastSyncAt": int(time.time() * 1000),
        "task": {
            "commandId": cmd_id,
            "title": action_title,
            "step": "Checking Wi-Fi & Clash Mi VPN...",
            "progress": 5,
            "done": False,
            "error": None,
        },
        "question": None,
    })
    _tick(progress_cb, {"title": action_title, "step": "Checking Wi-Fi & Clash Mi VPN...", "progress": 5})

    wifi_ok, vpn_ok, net_code, net_msg = _check_network(wait_vpn=True)
    if net_code is not None:
        fail_task = {
            "commandId": cmd_id,
            "title": action_title,
            "step": "",
            "progress": None,
            "done": True,
            "error": net_msg,
        }
        _http_json("POST", state_url, {
            "status": "idle",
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
            "deviceApps": _serialize_device_apps(store),
            "lastSyncAt": int(time.time() * 1000),
            "task": fail_task,
            "question": None,
        })
        _tick(progress_cb, {"title": action_title, "step": net_msg}, final=True)
        return 0

    held.start()
    release_audio = awake.hold()
    stop_event = threading.Event()
    publish_lock = threading.Lock()
    last_sent_at = 0.0
    last_phase = ""
    last_pct = -100
    last_qid = None
    question_deadlines = {}

    def publish_running(force=False):
        nonlocal last_sent_at, last_phase, last_pct, last_qid
        with publish_lock:
            now = time.monotonic()
            with store.lock:
                cur_setup = dict(store.i.get("setup") or {})
                raw_task = store.i.get("task")
                raw_q = store.i.get("question")

            task_obj = _serialize_task(raw_task, cmd_id)
            q_obj = _serialize_question(raw_q)
            qid = q_obj["id"] if q_obj else None

            if qid is not None and qid not in question_deadlines:
                question_deadlines[qid] = now + QUESTION_TIMEOUT
            elif qid is not None and now >= question_deadlines.get(qid, now + 1):
                log("runner: auto-cancelling unanswered question id=%s" % qid)
                store.answer(qid, None)
                q_obj = None
                qid = None

            phase = _task_phase(task_obj["step"]) if task_obj else ""
            pct = task_obj["progress"] if (task_obj and isinstance(task_obj.get("progress"), int)) else -1

            should_send = force or (now - last_sent_at >= HEARTBEAT_INTERVAL)
            if not should_send:
                if qid != last_qid:
                    should_send = True
                elif task_obj and (phase != last_phase or (pct >= 0 and abs(pct - last_pct) >= PCT_STEP_THRESHOLD)):
                    should_send = True

            if not should_send:
                return

            payload = {
                "status": "running",
                "version": VERSION,
                "paired": bool(cur_setup.get("paired")),
                "signedIn": bool(cur_setup.get("signed_in") or cur_setup.get("enterprise")),
                "deviceName": cur_setup.get("device_name") or "",
                "appleEmail": cur_setup.get("email") or "",
                "wifiOk": True,
                "vpnOk": True,
                "networkError": None,
                "networkMessage": None,
                "installedApps": _serialize_installed(),
                "deviceApps": _serialize_device_apps(store),
                "lastSyncAt": int(time.time() * 1000),
                "task": task_obj,
                "question": q_obj,
            }
            code, _ = _http_json("POST", state_url, payload, timeout=6)
            if code:
                last_sent_at = now
                last_phase = phase
                last_pct = pct
                last_qid = qid

    def monitor_loop():
        last_q_poll = 0.0
        while not stop_event.is_set() and store.busy():
            publish_running(force=False)
            now = time.monotonic()
            with store.lock:
                has_q = store.i.get("question") is not None
            if has_q and now - last_q_poll >= QUESTION_POLL_INTERVAL:
                last_q_poll = now
                c, r = _http_json("GET", next_url, timeout=5)
                if c == 200 and r.get("hasCommand") and isinstance(r.get("command"), dict):
                    q_cmd = r["command"]
                    if q_cmd.get("action") == "answer":
                        store.answer(q_cmd.get("questionId"), q_cmd.get("value"))
                        publish_running(force=True)
                    elif q_cmd.get("action") == "stop":
                        store.cancelled.set()
                        stop_event.set()
                        break
            stop_event.wait(0.6)

    try:
        if action == "install_url":
            ipa_url = str(cmd.get("url") or "").strip()
            if not ipa_url.startswith("https://"):
                raise ValueError("Direct IPA URL must start with https://")
            custom_name = str(cmd.get("customName") or "").strip()[:60]
            custom_icon_url = str(cmd.get("customIconUrl") or "").strip()
            clone_mode = bool(cmd.get("cloneMode"))
            install_opts = install.Options(
                remove_extensions=bool(cmd.get("removeExtensions")),
                custom_name=custom_name,
                clone_mode=clone_mode,
            )
            spawned = store.spawn(
                action_title,
                {"action": "install_url", "url": ipa_url, "name": custom_name or app_name},
                lambda a, u=ipa_url, o=install_opts, ic=custom_icon_url: a.install_url(u, opts=o, icon_url=ic),
            )
        elif action == "lc_patch_app":
            platform_slug = str(cmd.get("platformSlug") or "app").strip()
            bundle_id = str(cmd.get("bundleId") or "").strip()
            bundle_aliases = cmd.get("bundleAliases") if isinstance(cmd.get("bundleAliases"), list) else []
            ipa_url = str(cmd.get("url") or "").strip()
            tweak_specs = cmd.get("tweakUrls") if isinstance(cmd.get("tweakUrls"), list) else []
            custom_name = str(cmd.get("customName") or "").strip()[:60]
            custom_icon_url = str(cmd.get("customIconUrl") or "").strip()
            lc_ipa_url = str(cmd.get("liveContainerIpaUrl") or "").strip()
            force_reinstall = bool(cmd.get("forceReinstall"))
            spawned = store.spawn(
                action_title,
                {"action": "lc_patch_app", "platformSlug": platform_slug, "name": app_name},
                lambda a, ps=platform_slug, bid=bundle_id, ba=bundle_aliases, u=ipa_url, tw=tweak_specs, cn=custom_name, ci=custom_icon_url, lcu=lc_ipa_url, fr=force_reinstall: lcpatcher.patch_in_livecontainer(
                    a,
                    platform_slug=ps,
                    bundle_id=bid,
                    bundle_aliases=ba,
                    ipa_url=u,
                    tweak_specs=tw,
                    custom_name=cn,
                    custom_icon_url=ci,
                    livecontainer_ipa_url=lcu,
                    force_reinstall=fr,
                ),
            )
        elif action == "refresh_all":
            spawned = store.spawn(
                action_title,
                {"action": "refresh_all"},
                lambda a: a.refresh_all(),
            )
        elif action == "delete":
            bid = str(cmd.get("bundleId") or "").strip()
            if not bid:
                raise ValueError("Missing bundleId for delete")
            spawned = store.spawn(
                action_title,
                {"action": "delete", "bundle_id": bid, "name": app_name},
                lambda a, b=bid: a.delete_app(b),
            )
        else:
            raise ValueError("Unsupported action: %s" % action)

        if not spawned:
            raise RuntimeError("A7Store is busy with another task.")

        monitor = threading.Thread(target=monitor_loop, daemon=True, name="runner-monitor")
        monitor.start()

        while store.busy() and not stop_event.is_set():
            with store.lock:
                snap_task = dict(store.i["task"]) if store.i.get("task") else None
            _tick(progress_cb, snap_task or {"title": action_title, "step": action_title}, final=False)
            stop_event.wait(1.0)

        stop_event.set()
        monitor.join(timeout=2.0)

        with store.lock:
            cur_setup = dict(store.i.get("setup") or {})
            final_raw = dict(store.i["task"]) if store.i.get("task") else {
                "title": action_title,
                "step": "Done.",
                "progress": 100,
                "done": True,
                "error": "",
            }
        final_task = _serialize_task(final_raw, cmd_id)
        final_task["done"] = True

        # Refresh installed iPhone apps + LiveContainer guest apps after install/patch/delete succeeds
        if not final_task.get("error") and action in ("install_url", "lc_patch_app", "delete"):
            _refresh_device_apps(store)

        lc_installed, lc_bid, lc_apps = _serialize_livecontainer(store)
        # Persist final idle state + real task outcome in R2 (NEVER wipe it!)
        _http_json("POST", state_url, {
            "status": "idle",
            "version": VERSION,
            "paired": bool(cur_setup.get("paired")),
            "signedIn": bool(cur_setup.get("signed_in") or cur_setup.get("enterprise")),
            "deviceName": cur_setup.get("device_name") or "",
            "appleEmail": cur_setup.get("email") or "",
            "wifiOk": True,
            "vpnOk": True,
            "networkError": None,
            "networkMessage": None,
            "installedApps": _serialize_installed(),
            "deviceApps": _serialize_device_apps(store),
            "liveContainerInstalled": lc_installed,
            "liveContainerBundleId": lc_bid,
            "lcApps": lc_apps,
            "lastSyncAt": int(time.time() * 1000),
            "task": final_task,
            "question": None,
        }, timeout=8)
        _tick(
            progress_cb,
            {"title": final_task["title"], "step": final_task.get("error") or final_task.get("step") or "Done"},
            final=True,
        )
        return 0
    except Exception as exc:
        err_msg = str(exc) or type(exc).__name__
        _http_json("POST", state_url, {
            "status": "idle",
            "version": VERSION,
            "paired": bool(setup.get("paired")),
            "signedIn": bool(setup.get("signed_in") or setup.get("enterprise")),
            "deviceName": setup.get("device_name") or "",
            "appleEmail": setup.get("email") or "",
            "installedApps": _serialize_installed(),
            "deviceApps": _serialize_device_apps(store),
            "lastSyncAt": int(time.time() * 1000),
            "task": {
                "commandId": cmd_id,
                "title": action_title,
                "step": "",
                "progress": None,
                "done": True,
                "error": err_msg,
            },
            "question": None,
        }, timeout=6)
        _tick(progress_cb, {"title": action_title, "step": err_msg}, final=True)
        return 0
    finally:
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
