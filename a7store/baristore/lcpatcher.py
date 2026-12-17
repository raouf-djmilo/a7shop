"""A7Pass LiveContainer Deep Patcher (`house_arrest` AFC engine):

Installs, updates, and patches guest iOS apps directly inside LiveContainer's
developer-signed container using Apple's official `house_arrest` service:
  - /Documents/Applications/<AppFolder>.app/   (app bundle, Info.plist, LCAppInfo.plist, icons, .bundle resources)
  - /Documents/Tweaks/a7pass-<slug>/           (per-app .dylib & .framework tweaks loaded by TweakLoader)

Verified against LiveContainer v3.2.0 (`LCAppInfo.m` & `TweakLoader/TweakLoader.m`):
  - `LCTweakFolder` in `LCAppInfo.plist` selects the subfolder under `/Documents/Tweaks/`.
  - `dontInjectTweakLoader` & `dontLoadTweakLoader` must be False.
  - `LCAppIconLight.png` & `LCAppIconDark.png` control LiveContainer's app icon & WebClip icon.
  - Pure-Python `ar` + `tarfile` extracts `.deb` packages natively inside a-Shell mini without external tools.
"""

import io
import os
import plistlib
import re
import shutil
import tarfile
import tempfile
import urllib.request
import zipfile

from . import lcapps, store
from .device import services
from .log import line as log

UA = (
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) "
    "AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1"
)
TWEAKS_ROOT = "/Documents/Tweaks"
MAX_TWEAK_DOWNLOAD = 60 << 20
MAX_ICON_DOWNLOAD = 4 << 20


def _download_bytes(url, max_bytes=MAX_TWEAK_DOWNLOAD, timeout=30):
    req = urllib.request.Request(
        url,
        headers={"User-Agent": UA, "Accept": "*/*"},
        method="GET",
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        data = resp.read(max_bytes + 1)
    if len(data) > max_bytes:
        raise ValueError("Downloaded file exceeds size limit.")
    return data


def _parse_ar_members(deb_bytes):
    """Pure-Python Unix `ar` archive parser for Debian `.deb` packages."""
    if not deb_bytes.startswith(b"!<arch>\n"):
        raise ValueError("Invalid .deb file (missing Unix ar header).")
    pos = 8
    n = len(deb_bytes)
    members = []
    while pos + 60 <= n:
        hdr = deb_bytes[pos : pos + 60]
        if hdr[58:60] != b"`\n":
            raise ValueError("Corrupted .deb ar member header.")
        raw_name = hdr[0:16].decode("ascii", "replace").strip().rstrip("/")
        size_str = hdr[48:58].decode("ascii", "replace").strip()
        size = int(size_str)
        pos += 60
        payload = deb_bytes[pos : pos + size]
        pos += size
        if pos % 2 == 1:
            pos += 1
        members.append((raw_name, payload))
    return members


def unpack_deb_to_dir(deb_bytes, dest_dir):
    """Extracts `.dylib`, `.framework/`, and `.bundle/` payloads from a `.deb` package.

    Returns `(tweak_items, bundle_dirs)` where:
      - `tweak_items`: list of local file/dir paths (`.dylib` or `.framework`) for `/Documents/Tweaks/<folder>/`
      - `bundle_dirs`: list of local `.bundle` directory paths for `/Documents/Applications/<App>.app/`
    """
    members = _parse_ar_members(deb_bytes)
    data_member = None
    for name, payload in members:
        if name.startswith("data.tar"):
            data_member = (name, payload)
            break
    if data_member is None:
        raise ValueError("Invalid .deb package (missing data.tar.* payload).")

    name, payload = data_member
    extract_root = os.path.join(dest_dir, "deb_root")
    os.makedirs(extract_root, exist_ok=True)

    # Open tar archive transparently (.gz, .bz2, .xz, plain .tar).
    # Note: zstd (.zst) is rare on iOS tweaks; surface a clear message if encountered.
    if name.endswith(".zst"):
        raise ValueError("This .deb uses zstd compression (.tar.zst). Please upload the .dylib or a .gz/.xz .deb.")

    with tarfile.open(fileobj=io.BytesIO(payload), mode="r:*") as tf:
        for member in tf.getmembers():
            # Prevent path traversal
            clean_parts = [p for p in member.name.replace("\\", "/").split("/") if p and p not in (".", "..")]
            if not clean_parts:
                continue
            target = os.path.join(extract_root, *clean_parts)
            if member.isdir():
                os.makedirs(target, exist_ok=True)
            elif member.isfile():
                os.makedirs(os.path.dirname(target), exist_ok=True)
                src = tf.extractfile(member)
                if src is not None:
                    with open(target, "wb") as out:
                        shutil.copyfileobj(src, out)

    tweak_items = []
    bundle_dirs = []
    seen_names = set()

    for root, dirs, files in os.walk(extract_root):
        # Capture `.framework` and `.bundle` directories intact without descending into them
        keep_dirs = []
        for d in sorted(dirs):
            full = os.path.join(root, d)
            lower = d.lower()
            if lower.endswith(".framework"):
                if d not in seen_names:
                    tweak_items.append(full)
                    seen_names.add(d)
            elif lower.endswith(".bundle"):
                if d not in seen_names:
                    bundle_dirs.append(full)
                    seen_names.add(d)
            else:
                keep_dirs.append(d)
        dirs[:] = keep_dirs

        for fn in sorted(files):
            if fn.lower().endswith(".dylib"):
                full = os.path.join(root, fn)
                if fn not in seen_names:
                    tweak_items.append(full)
                    seen_names.add(fn)

    if not tweak_items:
        raise ValueError("No .dylib or .framework binaries found inside .deb package.")
    return tweak_items, bundle_dirs


# --- AFC filesystem helpers ---------------------------------------------------------

def afc_makedirs(afc, path):
    parts = [p for p in path.split("/") if p]
    cur = ""
    for p in parts:
        cur += "/" + p
        try:
            afc.mkdir(cur)
        except services.ServiceError:
            pass


def afc_rm_tree(afc, path):
    """Recursively removes a file or directory over AFC (non-fatal if missing)."""
    try:
        entries = afc.read_dir(path)
    except services.ServiceError:
        try:
            afc.remove(path)
        except services.ServiceError:
            pass
        return
    for name in entries:
        afc_rm_tree(afc, path.rstrip("/") + "/" + name)
    try:
        afc.remove(path)
    except services.ServiceError:
        pass


def afc_upload_bytes(afc, remote_path, data):
    afc.write_file(remote_path, io.BytesIO(data), len(data))


def afc_upload_path(afc, local_path, remote_path, progress=None, state_counter=None):
    if os.path.isdir(local_path):
        afc_makedirs(afc, remote_path)
        for name in sorted(os.listdir(local_path)):
            afc_upload_path(
                afc,
                os.path.join(local_path, name),
                remote_path.rstrip("/") + "/" + name,
                progress=progress,
                state_counter=state_counter,
            )
    elif os.path.isfile(local_path):
        size = os.path.getsize(local_path)
        with open(local_path, "rb") as f:
            afc.write_file(remote_path, f, size)
        if state_counter is not None:
            state_counter[0] += 1
            if progress and (state_counter[0] % 8 == 0 or state_counter[0] == state_counter[1]):
                pct = 30 + int((state_counter[0] / max(state_counter[1], 1)) * 45)
                progress("Uploading app files (%d/%d)" % (state_counter[0], state_counter[1]), min(pct, 75))


def _count_files(path):
    if os.path.isfile(path):
        return 1
    total = 0
    for _, _, files in os.walk(path):
        total += len(files)
    return total


def find_livecontainer_bundle_id(device_apps):
    """Find installed LiveContainer bundle ID (exact or developer-team suffixed)."""
    for d in device_apps or []:
        bid = str(d.get("bundle_id") or d.get("bundleId") or "").strip()
        if bid.lower().startswith("com.kdt.livecontainer"):
            return bid
    return None


def _safe_folder_slug(text):
    clean = re.sub(r"[^a-zA-Z0-9._-]+", "-", str(text or "app")).strip("-")
    return (clean[:40] or "app").lower()


def _find_guest_folder(afc, targets):
    """Locate an already-installed guest `.app` folder inside LiveContainer."""
    try:
        folders = afc.read_dir(lcapps.APPS)
    except services.ServiceError:
        return None
    want = {str(t).strip().lower() for t in targets if t}
    for folder in sorted(folders, key=str.casefold):
        if not folder.endswith(".app"):
            continue
        base = "%s/%s" % (lcapps.APPS, folder)
        info = lcapps._plist(afc, base + "/Info.plist") or {}
        lc = lcapps._plist(afc, base + "/LCAppInfo.plist") or {}
        orig = str(lc.get("LCOrignalBundleIdentifier") or info.get("CFBundleIdentifier") or "").strip().lower()
        if orig in want or any(orig.startswith(t + ".") for t in want):
            return folder
    return None


def patch_in_livecontainer(
    app_obj,
    platform_slug,
    bundle_id,
    bundle_aliases=(),
    ipa_url="",
    tweak_specs=(),
    custom_name="",
    custom_icon_url="",
    livecontainer_ipa_url="",
    force_reinstall=False,
):
    """Install/update a guest app inside LiveContainer and inject tweaks/name/icon via house_arrest."""
    # 1. Check LiveContainer presence; auto-install it if missing!
    app_obj.progress("Checking LiveContainer...", 6)
    try:
        app_obj.load_device_apps()
    except Exception:
        pass
    with app_obj.lock:
        dev_apps = list(app_obj.i.get("device_apps") or [])
    lc_bid = find_livecontainer_bundle_id(dev_apps)

    if not lc_bid:
        if not livecontainer_ipa_url or not str(livecontainer_ipa_url).startswith("https://"):
            raise RuntimeError("LiveContainer is not installed yet. Install LiveContainer from Free Apps first.")
        app_obj.progress("Installing LiveContainer (1-time)...", 10)
        app_obj.install_url(livecontainer_ipa_url)
        app_obj.load_device_apps()
        with app_obj.lock:
            dev_apps = list(app_obj.i.get("device_apps") or [])
        lc_bid = find_livecontainer_bundle_id(dev_apps)
        if not lc_bid:
            raise RuntimeError("LiveContainer installed but could not be detected. Tap Trust in Settings and retry.")

    session = app_obj.device()
    afc = services.app_container(session, lc_bid, False)
    work = tempfile.mkdtemp(prefix="a7lc_")
    try:
        afc_makedirs(afc, lcapps.APPS)
        afc_makedirs(afc, TWEAKS_ROOT)

        targets = [bundle_id] + list(bundle_aliases or [])
        folder = None if force_reinstall else _find_guest_folder(afc, targets)
        guest_bundle_id = bundle_id

        # 2. If guest app is not yet inside LiveContainer, download IPA & upload `.app` bundle via AFC
        if not folder:
            if not ipa_url or not str(ipa_url).startswith("https://"):
                raise RuntimeError("Base IPA URL is required to add this app to LiveContainer.")
            app_obj.progress("Downloading Base IPA...", 18)
            ipa_path = store.download(
                {"url": ipa_url, "version": "patcher", "date": "", "sha256": "", "size": 0},
                app_obj.downloading(),
            )
            app_obj.progress("Extracting IPA payload...", 28)
            extract_dir = os.path.join(work, "ipa")
            os.makedirs(extract_dir, exist_ok=True)
            app_local = None
            with zipfile.ZipFile(ipa_path, "r") as zf:
                zf.extractall(extract_dir)
            payload_dir = os.path.join(extract_dir, "Payload")
            if os.path.isdir(payload_dir):
                for entry in sorted(os.listdir(payload_dir)):
                    cand = os.path.join(payload_dir, entry)
                    if entry.endswith(".app") and os.path.isdir(cand):
                        app_local = cand
                        break
            if not app_local:
                raise RuntimeError("Invalid IPA: missing Payload/*.app bundle.")

            info_local_path = os.path.join(app_local, "Info.plist")
            if os.path.isfile(info_local_path):
                with open(info_local_path, "rb") as f:
                    info_data = plistlib.load(f)
                guest_bundle_id = str(info_data.get("CFBundleIdentifier") or bundle_id).strip() or bundle_id

            folder = "%s.app" % re.sub(r"[^a-zA-Z0-9._-]+", "_", guest_bundle_id)
            remote_app = "%s/%s" % (lcapps.APPS, folder)
            afc_rm_tree(afc, remote_app)

            total_files = _count_files(app_local)
            app_obj.progress("Sending app to LiveContainer...", 32)
            afc_upload_path(
                afc,
                app_local,
                remote_app,
                progress=app_obj.progress,
                state_counter=[0, total_files],
            )
            lcapps.give_container(afc, folder, guest_bundle_id)
        else:
            app_obj.progress("App found in LiveContainer — fast patching...", 55)

        remote_app = "%s/%s" % (lcapps.APPS, folder)
        lc_plist_path = remote_app + "/LCAppInfo.plist"
        lc_plist = lcapps._plist(afc, lc_plist_path) or {}
        if guest_bundle_id and not lc_plist.get("LCOrignalBundleIdentifier"):
            lc_plist["LCOrignalBundleIdentifier"] = guest_bundle_id

        # 3. Unpack & inject modular tweaks (.dylib / .deb -> .dylib, .framework, .bundle)
        tweak_folder_name = "a7pass-" + _safe_folder_slug(platform_slug)
        remote_tweak_dir = "%s/%s" % (TWEAKS_ROOT, tweak_folder_name)
        afc_rm_tree(afc, remote_tweak_dir)

        injected_count = 0
        if tweak_specs:
            afc_makedirs(afc, remote_tweak_dir)
            app_obj.progress("Injecting %d tweak(s)..." % len(tweak_specs), 78)
            for idx, spec in enumerate(tweak_specs):
                t_url = str(spec.get("url") or "").strip()
                t_name = str(spec.get("filename") or ("tweak_%d.dylib" % idx)).strip()
                if not t_url.startswith("https://"):
                    continue
                raw = _download_bytes(t_url, MAX_TWEAK_DOWNLOAD, timeout=35)
                if t_name.lower().endswith(".deb") or raw.startswith(b"!<arch>\n"):
                    sub = os.path.join(work, "tweak_%d" % idx)
                    os.makedirs(sub, exist_ok=True)
                    tweak_items, bundle_dirs = unpack_deb_to_dir(raw, sub)
                    for item in tweak_items:
                        afc_upload_path(
                            afc,
                            item,
                            remote_tweak_dir + "/" + os.path.basename(item),
                        )
                        injected_count += 1
                    for bdir in bundle_dirs:
                        bname = os.path.basename(bdir)
                        afc_rm_tree(afc, remote_app + "/" + bname)
                        afc_upload_path(afc, bdir, remote_app + "/" + bname)
                else:
                    safe_fn = re.sub(r"[^a-zA-Z0-9._-]+", "_", t_name)
                    if not safe_fn.lower().endswith(".dylib"):
                        safe_fn += ".dylib"
                    afc_upload_bytes(afc, remote_tweak_dir + "/" + safe_fn, raw)
                    injected_count += 1

            lc_plist["LCTweakFolder"] = tweak_folder_name
            lc_plist["dontInjectTweakLoader"] = False
            lc_plist["dontLoadTweakLoader"] = False
        else:
            lc_plist.pop("LCTweakFolder", None)

        lcapps._write(afc, lc_plist_path, lc_plist)
        lcapps.give_container(afc, folder, guest_bundle_id)

        # 4. Custom App Name in Info.plist
        clean_name = str(custom_name or "").strip()[:60]
        if clean_name:
            app_obj.progress("Applying custom app name...", 88)
            info_path = remote_app + "/Info.plist"
            info_plist = lcapps._plist(afc, info_path)
            if isinstance(info_plist, dict):
                info_plist["CFBundleDisplayName"] = clean_name
                info_plist["CFBundleName"] = clean_name
                lcapps._write(afc, info_path, info_plist)

        # 5. Custom App Icon (Light + Dark cache files read by LiveContainer)
        clean_icon = str(custom_icon_url or "").strip()
        if clean_icon.startswith("https://"):
            app_obj.progress("Applying custom icon...", 93)
            try:
                icon_bytes = _download_bytes(clean_icon, MAX_ICON_DOWNLOAD, timeout=20)
                if icon_bytes[:4] == b"\x89PNG":
                    afc_upload_bytes(afc, remote_app + "/LCAppIconLight.png", icon_bytes)
                    afc_upload_bytes(afc, remote_app + "/LCAppIconDark.png", icon_bytes)
            except Exception as exc:
                log("lcpatcher: custom icon skipped: %s" % exc)

        # Refresh LiveContainer apps cache
        try:
            lc_list = lcapps.read(afc)
            lcapps.save(lc_bid, lc_list)
            with app_obj.lock:
                app_obj.i["lc_apps"] = {"lc": lc_bid, "apps": lc_list}
        except Exception as exc:
            log("lcpatcher: lc_apps refresh skipped: %s" % exc)

        app_obj.progress("Patched in LiveContainer!", 100)
        summary = "Patched inside LiveContainer"
        if injected_count:
            summary += " (%d tweak binary%s)" % (injected_count, "" if injected_count == 1 else "ies")
        return summary
    finally:
        try:
            afc.close()
        except Exception:
            pass
        shutil.rmtree(work, ignore_errors=True)
