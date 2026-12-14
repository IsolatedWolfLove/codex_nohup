package main

import (
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"time"
)

// The tag workflow updates this manifest before building the desktop and mobile binaries.
//
//go:embed package.json
var versionManifest []byte

const releasesPage = "https://github.com/IsolatedWolfLove/codex_nohup/releases"
const latestAPI = "https://api.github.com/repos/IsolatedWolfLove/codex_nohup/releases/latest"

var stableTag = regexp.MustCompile(`^v?(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})$`)

type UpdatePackage struct {
	Name  string `json:"name"`
	Label string `json:"label"`
}
type UpdateInfo struct {
	Tag       string          `json:"tag"`
	Available bool            `json:"available"`
	Packages  []UpdatePackage `json:"packages"`
	Notes     string          `json:"notes"`
}

type githubRelease struct {
	Tag        string `json:"tag_name"`
	Draft      bool   `json:"draft"`
	Prerelease bool   `json:"prerelease"`
	Notes      string `json:"body"`
	Assets     []struct {
		Name  string `json:"name"`
		State string `json:"state"`
	} `json:"assets"`
}

func (a *App) AppVersion() string {
	var manifest struct{ Version string }
	_ = json.Unmarshal(versionManifest, &manifest)
	return manifest.Version
}

func newerRelease(current, tag string) (bool, error) {
	base, _, pre := strings.Cut(current, "-")
	old, next := stableTag.FindStringSubmatch(base), stableTag.FindStringSubmatch(tag)
	if old == nil || next == nil {
		return false, errors.New("无法识别发行版本号")
	}
	for i := 1; i <= 3; i++ {
		a, _ := strconv.Atoi(old[i])
		b, _ := strconv.Atoi(next[i])
		if a != b {
			return b > a, nil
		}
	}
	return pre, nil
}

func updatePackages(tag, platform, arch string) []UpdatePackage {
	base := "nohop-codex-" + strings.TrimPrefix(tag, "v") + "-" + platform + "-" + arch
	switch platform {
	case "linux":
		return []UpdatePackage{{base + ".deb", "Debian / Ubuntu 安装包"}, {base + ".tar.gz", "Linux 压缩包"}}
	case "windows":
		return []UpdatePackage{{base + "-installer.exe", "Windows 安装程序"}, {base + ".exe", "Windows 便携版"}}
	case "android":
		return []UpdatePackage{{base + ".apk", "Android 安装包"}}
	}
	return nil
}

func fetchUpdate(ctx context.Context, client *http.Client, current, platform, arch string) (UpdateInfo, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, latestAPI, nil)
	if err != nil {
		return UpdateInfo{}, err
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("User-Agent", "Nohop-Codex/"+current)
	res, err := client.Do(req)
	if err != nil {
		return UpdateInfo{}, fmt.Errorf("连接 GitHub 失败：%w", err)
	}
	defer res.Body.Close()
	switch res.StatusCode {
	case 404:
		return UpdateInfo{}, errors.New("未找到公开正式版，请查看发布页")
	case 403, 429:
		return UpdateInfo{}, errors.New("GitHub 暂时限制了请求，请稍后重试")
	case 200:
	default:
		return UpdateInfo{}, fmt.Errorf("检查更新失败（HTTP %d）", res.StatusCode)
	}
	var release githubRelease
	if json.NewDecoder(io.LimitReader(res.Body, 1<<20)).Decode(&release) != nil || release.Prerelease || release.Draft {
		return UpdateInfo{}, errors.New("未获取到有效的正式版信息")
	}
	available, err := newerRelease(current, release.Tag)
	if err != nil {
		return UpdateInfo{}, err
	}
	result := UpdateInfo{Tag: release.Tag, Available: available, Packages: []UpdatePackage{}, Notes: strings.TrimSpace(release.Notes)}
	if available {
		for _, pkg := range updatePackages(release.Tag, platform, arch) {
			for _, asset := range release.Assets {
				if asset.Name == pkg.Name && asset.State == "uploaded" {
					result.Packages = append(result.Packages, pkg)
					break
				}
			}
		}
	}
	return result, nil
}

func (a *App) CheckForUpdate() (UpdateInfo, error) {
	client := &http.Client{Timeout: 10 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	return fetchUpdate(a.ctx, client, a.AppVersion(), runtime.GOOS, runtime.GOARCH)
}

// Never open arbitrary URLs from release notes, API data or the renderer.
func updateLink(tag, name, platform, arch string) (string, error) {
	if tag == "" && name == "" {
		return releasesPage, nil
	}
	if !stableTag.MatchString(tag) {
		return "", errors.New("无效的发布标签")
	}
	if name == "" {
		return releasesPage + "/tag/" + tag, nil
	}
	for _, pkg := range updatePackages(tag, platform, arch) {
		if pkg.Name == name {
			return releasesPage + "/download/" + tag + "/" + name, nil
		}
	}
	return "", errors.New("此安装包与当前系统不匹配")
}

func (a *App) OpenUpdate(tag, name string) error {
	url, err := updateLink(tag, name, runtime.GOOS, runtime.GOARCH)
	if err != nil {
		return err
	}
	return a.openURL(url)
}
