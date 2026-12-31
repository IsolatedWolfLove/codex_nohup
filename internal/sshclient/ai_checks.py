# Shared read-only checks for the installer and the long-lived listener.
import hashlib
import json
import os
from pathlib import Path
import shutil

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
# Released scripts in order, newest last. A marker alone doesn't establish
# that the user hasn't edited the script. Unknown/newer versions are left alone.
releases = (
    "02d32a3a27d7afbc1275743fe1225055a434fae51cd90befbf409d1fea356993",
    "29f9a252cc2d11bd6991ca93e6617e2d37c2c1f53b099514965e207505cfac68",
    "a1467021975e1be8d3bb2b8779b571d2a92150efba6f8e1715ea74aea7d70b4d",
    "80bc048bcf9f37a0ac1e9d57d492908ebf8aa77c037c0a159f2ea356812416b7",
    "7c13c6a3fd2c2dd6c41ebb7d57f0ce914cb7af0b0b2e19bfd9531a2e6a74aac1",
    "ea43fc536af658c554d331ddfba29f371a4204de055503a77910e0ee7553c922",
    "44668f693ff01297ba8456aa0d831347bb763f405d38854887a7345650f20ef4",
    "5101eab42518c7cc8a123fb3b276df4ff20658d7dd4be8ab1e88f76450b43f88",
)


def digest(content):
    return hashlib.sha256(content.replace(b"\r\n", b"\n")).hexdigest()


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


def integration_status(tool):
    paths = os.pathsep.join([os.environ.get("PATH", ""), str(home / ".local/bin"),
                             str(home / ".npm-global/bin"), str(home / ".bun/bin")])
    item = {"tool": tool, "found": bool(shutil.which(tool, path=paths)), "enabled": False}
    try:
        cfg, _ = load(configs[tool])
        if tool == "agy":
            registered = key in cfg
            complete = cfg.get(key) == {e: [entry(tool)] for e in events[tool]}
        else:
            hooks = cfg.get("hooks", {})
            registered = any(h.get("command") == command(tool) for groups in hooks.values()
                             for group in groups for h in group.get("hooks", []))
            managed = {"hooks": [entry(tool)]}
            complete = all(managed in hooks.get(event, []) for event in events[tool])
        item["enabled"] = registered
        if not registered:
            return item
        script = root / (tool + ".py")
        if root.resolve() != root or script.is_symlink() or (script.exists() and not script.is_file()):
            item["issue"] = "modified"
            item["error"] = "脚本路径包含链接或非普通文件，请先手动移开后重新检测"
        elif not script.exists():
            item["issue"] = "missing"
            item["error"] = "通知脚本缺失，可直接修复"
            item["repairToken"] = "missing"
        elif script.stat().st_size > 65536:
            item["issue"] = "modified"
            item["error"] = "脚本超过 64 KiB，请先手动备份并移开后重新检测"
        else:
            source = script.read_bytes()
            version = digest(source)
            if version != releases[-1]:
                item["updateAvailable"] = version in releases
                item["issue"] = "outdated" if version in releases else "modified"
                # Bind explicit consent to the exact bytes shown as mismatched.
                item["repairToken"] = hashlib.sha256(source).hexdigest()
            elif not complete:
                item["issue"] = "rules"
            elif not os.access(root, os.W_OK | os.X_OK):
                item["issue"] = "storage"
            else:
                fault = root / ("fault-" + tool)
                if fault.is_file() and not fault.is_symlink():
                    with fault.open("rb") as f:
                        item["issue"] = "storage" if f.read(8) == b"storage" else "runtime"
    except Exception:
        item["issue"] = "config"
        item["error"] = "配置不可读或格式不受支持，已跳过"
    return item
