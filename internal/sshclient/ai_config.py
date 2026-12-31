# ai_checks.py is embedded first. Only install/remove edit tool settings.
import base64
import fcntl
import sys
import tempfile


def atomic(path, content, previous=None, create_only=False):
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as f:
        try:
            f.write(content)
            f.flush()
            if previous is not None and (path.is_symlink() or path.read_bytes() != previous):
                raise ValueError("通知脚本已变化，请重新检测")
            if create_only:
                # A file created after the probe must never be overwritten.
                os.link(f.name, path)
            else:
                os.replace(f.name, path)
        finally:
            if os.path.exists(f.name):
                os.unlink(f.name)


def backup(path, original):
    if path.is_symlink() or path.read_bytes() != original:
        raise ValueError("配置已变化，请重试")
    with tempfile.NamedTemporaryFile(prefix=path.name + ".nohop-", suffix=".bak", dir=path.parent, delete=False) as f:
        f.write(original)
        f.flush()
        os.fsync(f.fileno())
        return Path(f.name).name


def sync_script(tool, content, confirmed=None):
    script = root / (tool + ".py")
    if digest(content) != releases[-1] or root.resolve() != root or script.is_symlink():
        raise ValueError("通知脚本或目录不安全，请检查路径后重新检测")
    if confirmed == "missing" and integration_status(tool).get("repairToken") == confirmed:
        root.mkdir(mode=0o700, parents=True, exist_ok=True)
    # Two clients may reconnect at the same time. Re-read under the lock so
    # the second client doesn't back up or replace the same version again.
    directory = os.open(root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        fcntl.flock(directory, fcntl.LOCK_EX)
        item = integration_status(tool)
        if confirmed is None and not item.get("updateAvailable"):
            return
        if not item["enabled"] or not item.get("repairToken") or (confirmed is not None and item["repairToken"] != confirmed):
            raise ValueError("通知脚本或配置已变化，请重新检测")
        if tool == "agy" and load(configs[tool])[0].get(key) != {e: [entry(tool)] for e in events[tool]}:
            if confirmed is not None:
                raise ValueError("同名 agy 配置已被修改，请手动检查")
            return
        if confirmed == "missing":
            atomic(script, content, create_only=True)
            return
        previous = script.read_bytes()
        if hashlib.sha256(previous).hexdigest() != item["repairToken"]:
            raise ValueError("通知脚本已变化，请重新检测")
        saved = backup(script, previous)
        atomic(script, content, previous)
        return saved
    finally:
        os.close(directory)


def change(tool, install):
    script = root / (tool + ".py")
    if script.is_symlink():
        raise ValueError("通知脚本路径已被其他文件占用")
    path = configs[tool]
    cfg, original = load(path)
    if script.exists() and not script.read_bytes().replace(b"\r\n", b"\n").startswith(marker):
        raise ValueError("通知脚本路径已被其他文件占用")
    if tool == "agy":
        managed = {event: [entry(tool)] for event in events[tool]}
        if key in cfg and cfg[key] != managed:
            raise ValueError("同名 agy 配置已被修改，请手动检查")
        cfg.pop(key, None)
        if install:
            cfg[key] = managed
    else:
        hooks = cfg.setdefault("hooks", {})
        for event in events[tool]:
            groups = hooks.get(event, [])
            managed = {"hooks": [entry(tool)]}
            remaining = [group for group in groups if group != managed]
            if any(h.get("command") == command(tool) for g in remaining for h in g.get("hooks", [])):
                raise ValueError("通知规则已被修改，请手动检查")
            if install:
                remaining.append(managed)
            if remaining:
                hooks[event] = remaining
            elif groups:
                del hooks[event]
        if not hooks:
            cfg.pop("hooks", None)
    if original is not None:
        backup(path, original)
    if install:
        atomic(script, base64.b64decode(sys.argv[3]))
    atomic(path, (json.dumps(cfg, ensure_ascii=False, indent=2) + "\n").encode())
    if not install:
        for path in (script, root / ("status-" + tool + ".json"), root / ("fault-" + tool)):
            if path.is_file() and not path.is_symlink():
                path.unlink()


try:
    action, tool = sys.argv[1:3]
    saved = None
    if action in ("install", "remove"):
        item = integration_status(tool)
        if action == "install" and item.get("updateAvailable"):
            saved = sync_script(tool, base64.b64decode(sys.argv[3], validate=True), item["repairToken"])
        elif item["enabled"] != (action == "install"):
            change(tool, action == "install")
    if action == "repair":
        saved = sync_script(tool, base64.b64decode(sys.argv[3], validate=True), sys.argv[4])
    items = [integration_status(name) for name in configs]
    if saved:
        next(item for item in items if item["tool"] == tool)["backupName"] = saved
    if action == "sync":
        content = base64.b64decode(sys.argv[3], validate=True)
        for item in items:
            if item.get("updateAvailable"):
                try:
                    sync_script(item["tool"], content)
                    updated = integration_status(item["tool"])
                    item.clear()
                    item.update(updated)
                except Exception:
                    # Leave the previous script and its listener usable.
                    item["updateError"] = "通知脚本自动更新失败，请在工具集成中检查"
    print(json.dumps(items))
except Exception as err:
    sys.exit("无法更新 AI 工具配置：" + str(err))
