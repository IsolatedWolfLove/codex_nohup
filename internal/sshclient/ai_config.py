# Run via python3 -I -c on the selected host. Only install/remove edit tool settings.
import base64
import fcntl
import hashlib
import json
import os
from pathlib import Path
import shutil
import sys
import tempfile

home = Path.home()
root = home / ".local/share/nohop-codex/hooks"
configs = {
    "codex": Path(os.getenv("CODEX_HOME") or home / ".codex") / "hooks.json",
    "claude": Path(os.getenv("CLAUDE_CONFIG_DIR") or home / ".claude") / "settings.json",
    "agy": home / ".gemini/config/hooks.json",
}
events = {
    "codex": ["UserPromptSubmit", "PermissionRequest", "PostToolUse", "Stop", "Interrupt"],
    "claude": ["UserPromptSubmit", "PermissionRequest", "Notification", "PostToolUse", "Stop", "StopFailure", "Interrupt"],
    "agy": ["PreInvocation", "Stop"],
}
key = "nohop-codex-notifications"
# Older clients check the first line before uninstalling a managed hook.
marker = b"# Nohop Codex notification hook v1\n"
shared = marker + b"# Shared Codex routing v5\n"
# Released scripts in order, newest last. A marker alone doesn't establish
# that the user hasn't edited the script. Unknown/newer versions are left alone.
releases = (
    "02d32a3a27d7afbc1275743fe1225055a434fae51cd90befbf409d1fea356993",
    "29f9a252cc2d11bd6991ca93e6617e2d37c2c1f53b099514965e207505cfac68",
    "a1467021975e1be8d3bb2b8779b571d2a92150efba6f8e1715ea74aea7d70b4d",
    "80bc048bcf9f37a0ac1e9d57d492908ebf8aa77c037c0a159f2ea356812416b7",
    "7c13c6a3fd2c2dd6c41ebb7d57f0ce914cb7af0b0b2e19bfd9531a2e6a74aac1",
)


def digest(content):
    return hashlib.sha256(content.replace(b"\r\n", b"\n")).hexdigest()


def needs_update(tool, content):
    normalized = content.replace(b"\r\n", b"\n")
    return digest(content) in releases[:-1] or (
        tool == "codex" and normalized.startswith(marker) and not normalized.startswith(shared))


def command(tool):
    return 'python3 -I "$HOME/.local/share/nohop-codex/hooks/' + tool + '.py" ' + tool


def entry(tool):
    return {"type": "command", "command": command(tool), "timeout": 4}


def load(path):
    if path.is_symlink() or not path.is_absolute():
        raise ValueError("不自动修改符号链接或相对路径")
    if not path.exists():
        return {}, None
    original = path.read_bytes()
    value = json.loads(original)
    if not isinstance(value, dict):
        raise ValueError("配置必须是 JSON 对象")
    return value, original


def status(tool):
    paths = os.pathsep.join([os.environ.get("PATH", ""), str(home / ".local/bin"),
                             str(home / ".npm-global/bin"), str(home / ".bun/bin")])
    item = {"tool": tool, "found": bool(shutil.which(tool, path=paths)), "enabled": False}
    try:
        cfg, _ = load(configs[tool])
        if tool == "agy":
            registered = key in cfg
        else:
            registered = any(h.get("command") == command(tool)
                             for groups in cfg.get("hooks", {}).values() for group in groups
                             for h in group.get("hooks", []))
        item["enabled"] = registered
        script = root / (tool + ".py")
        if registered and not script.is_file():
            item["error"] = "通知脚本缺失，请卸载后重新启用"
        elif registered and not script.is_symlink():
            item["updateAvailable"] = needs_update(tool, script.read_bytes())
    except Exception:
        item["error"] = "配置不可读或格式不受支持，已跳过"
    return item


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
        item = status(tool)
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
    if not install and script.exists():
        script.unlink()


try:
    action, tool = sys.argv[1:3]
    if action in ("install", "remove"):
        item = status(tool)
        upgrade = action == "install" and item.get("updateAvailable")
        if item["enabled"] != (action == "install") or upgrade:
            change(tool, action == "install", upgrade)
    items = [status(name) for name in configs]
    if action == "sync":
        content = base64.b64decode(sys.argv[3], validate=True)
        for item in items:
            if item.get("updateAvailable"):
                try:
                    sync_script(item["tool"], content)
                    item.update(status(item["tool"]))
                except Exception:
                    # Leave the previous script and its listener usable.
                    item["updateError"] = "通知脚本自动更新失败，请在工具集成中检查"
    print(json.dumps(items))
except Exception as err:
    sys.exit("无法更新 AI 工具配置：" + str(err))
