# Run via python3 -I -c on the selected host. Only an explicit install/remove changes files.
import base64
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
        if registered and not (root / (tool + ".py")).is_file():
            item["error"] = "通知脚本缺失，请卸载后重新启用"
    except Exception:
        item["error"] = "配置不可读或格式不受支持，已跳过"
    return item


def atomic(path, content):
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as f:
        try:
            f.write(content)
            f.flush()
            os.replace(f.name, path)
        finally:
            if os.path.exists(f.name):
                os.unlink(f.name)


def change(tool, install):
    path = configs[tool]
    cfg, original = load(path)
    script = root / (tool + ".py")
    if script.is_symlink() or (script.exists() and not script.read_bytes().startswith(b"# Nohop Codex notification hook v1\n")):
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
        if path.read_bytes() != original:
            raise ValueError("配置已变化，请重试")
        with tempfile.NamedTemporaryFile(prefix=path.name + ".nohop-", suffix=".bak", dir=path.parent, delete=False) as backup:
            backup.write(original)
    if install:
        atomic(script, base64.b64decode(sys.argv[3]))
    atomic(path, (json.dumps(cfg, ensure_ascii=False, indent=2) + "\n").encode())
    if not install and script.exists():
        script.unlink()


try:
    action, tool = sys.argv[1:3]
    if action in ("install", "remove") and status(tool)["enabled"] != (action == "install"):
        change(tool, action == "install")
    print(json.dumps([status(name) for name in configs]))
except Exception as err:
    sys.exit("无法更新 AI 工具配置：" + str(err))
