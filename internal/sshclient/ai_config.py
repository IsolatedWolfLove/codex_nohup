# ai_checks.py is embedded first. Only install/remove edit tool settings.
import base64
import fcntl
import sys
import tempfile


def atomic(path, content, previous=None):
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as f:
        try:
            f.write(content)
            f.flush()
            if previous is not None and (path.is_symlink() or path.read_bytes() != previous):
                raise ValueError("通知脚本已变化，请重新检测")
            os.replace(f.name, path)
        finally:
            if os.path.exists(f.name):
                os.unlink(f.name)


def backup(path, original):
    if path.is_symlink() or path.read_bytes() != original:
        raise ValueError("配置已变化，请重试")
    with tempfile.NamedTemporaryFile(prefix=path.name + ".nohop-", suffix=".bak", dir=path.parent, delete=False) as f:
        f.write(original)


def sync_script(tool, content):
    script = root / (tool + ".py")
    if root.resolve() != root or script.is_symlink() or not script.is_file():
        return
    # Two clients may reconnect at the same time. Re-read under the lock so
    # the second client doesn't back up or replace the same version again.
    directory = os.open(root, os.O_RDONLY | os.O_DIRECTORY)
    try:
        fcntl.flock(directory, fcntl.LOCK_EX)
        item = integration_status(tool)
        if not item["enabled"] or item.get("error") or script.is_symlink():
            return
        if tool == "agy" and load(configs[tool])[0].get(key) != {e: [entry(tool)] for e in events[tool]}:
            return
        previous = script.read_bytes()
        if digest(previous) not in releases[:-1] or digest(content) != releases[-1]:
            return
        backup(script, previous)
        atomic(script, content, previous)
    finally:
        os.close(directory)


def change(tool, install, upgrade):
    script = root / (tool + ".py")
    if script.is_symlink():
        raise ValueError("通知脚本路径已被其他文件占用")
    if upgrade:
        # Keep hooks.json byte-for-byte intact, including trusted command paths.
        previous = script.read_bytes()
        if not needs_update(tool, previous):
            raise ValueError("通知脚本已变化，请重新检测")
        backup(script, previous)
        atomic(script, base64.b64decode(sys.argv[3]), previous)
        return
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
    if action in ("install", "remove"):
        item = integration_status(tool)
        upgrade = action == "install" and item.get("updateAvailable")
        if item["enabled"] != (action == "install") or upgrade:
            change(tool, action == "install", upgrade)
    items = [integration_status(name) for name in configs]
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
