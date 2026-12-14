package main

import (
	"io"
	"net/http"
	"strings"
	"testing"
)

func TestNewerRelease(t *testing.T) {
	if version := (&App{}).AppVersion(); version == "" {
		t.Fatal("missing embedded app version")
	}
	for _, tc := range []struct {
		current, tag string
		want         bool
	}{
		{"3.9.9", "v3.10.0", true},
		{"v3.4.0", "3.4.1", true},
		{"3.4.0", "v3.4.0", false},
		{"4.0.0", "v3.99.99", false},
		{"3.4.0-rc.1", "v3.4.0", true},
	} {
		if got, err := newerRelease(tc.current, tc.tag); err != nil || got != tc.want {
			t.Errorf("current %s, tag %s: got %v, %v", tc.current, tc.tag, got, err)
		}
	}
}

type releaseTransport struct {
	code int
	body string
}

func (r releaseTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	if req.Method != http.MethodGet || req.URL.String() != latestAPI {
		return nil, http.ErrNotSupported
	}
	return &http.Response{StatusCode: r.code, Body: io.NopCloser(strings.NewReader(r.body))}, nil
}

func TestFetchUpdate(t *testing.T) {
	client := &http.Client{Transport: releaseTransport{200, `{
		"tag_name":"v3.10.0", "body":" Changes ",
		"assets":[
			{"name":"nohop-codex-3.10.0-linux-amd64.tar.gz","state":"uploaded"},
			{"name":"nohop-codex-3.10.0-linux-arm64.deb","state":"uploaded"},
			{"name":"nohop-codex-3.10.0-linux-amd64.deb","state":"new"},
			{"name":"nohop-codex-3.10.0-windows-amd64.exe","state":"uploaded"},
			{"name":"nohop-codex-3.10.0-windows-amd64-installer.exe","state":"uploaded"},
			{"name":"nohop-codex-3.10.0-android-arm64.apk","state":"uploaded"},
			{"name":"other-linux-amd64.deb","state":"uploaded"}
		]}`}}
	for _, tc := range []struct {
		platform, arch, current string
		available               bool
		count                   int
		first                   string
	}{
		{"linux", "amd64", "3.9.0", true, 1, "linux-amd64.tar.gz"},
		{"windows", "amd64", "3.9.0", true, 2, "windows-amd64-installer.exe"},
		{"android", "arm64", "3.9.0", true, 1, "android-arm64.apk"},
		{"android", "amd64", "3.9.0", true, 0, ""},
		{"linux", "amd64", "3.10.0", false, 0, ""},
	} {
		got, err := fetchUpdate(t.Context(), client, tc.current, tc.platform, tc.arch)
		if err != nil || got.Tag != "v3.10.0" || got.Available != tc.available || got.Notes != "Changes" || len(got.Packages) != tc.count {
			t.Fatalf("%+v: got %+v, %v", tc, got, err)
		}
		if tc.count > 0 && got.Packages[0].Name != "nohop-codex-3.10.0-"+tc.first {
			t.Errorf("unexpected default %v", got.Packages)
		}
	}
}

func TestFetchUpdateErrors(t *testing.T) {
	for _, response := range []releaseTransport{
		{403, ""}, {404, ""}, {429, ""}, {500, ""}, {200, "{"},
		{200, `{"tag_name":"v5.0.0","draft":true}`},
		{200, `{"tag_name":"v5.0.0","prerelease":true}`},
		{200, `{"tag_name":"v5.0.0-beta"}`},
		{200, `{"tag_name":"v5.0.0/../foo"}`},
	} {
		if _, err := fetchUpdate(t.Context(), &http.Client{Transport: response}, "3.4.0", "linux", "amd64"); err == nil {
			t.Errorf("accepted invalid response %+v", response)
		}
	}
}

func TestUpdateLink(t *testing.T) {
	const name = "nohop-codex-3.5.0-linux-amd64.deb"
	for _, tc := range []struct{ tag, asset, suffix string }{
		{"", "", ""}, {"v3.5.0", "", "/tag/v3.5.0"}, {"v3.5.0", name, "/download/v3.5.0/" + name},
	} {
		if got, err := updateLink(tc.tag, tc.asset, "linux", "amd64"); err != nil || got != releasesPage+tc.suffix {
			t.Errorf("unexpected link %q, %v", got, err)
		}
	}
	for _, bad := range [][2]string{
		{"v3.5.0/../x", ""}, {"", name}, {"v3.5.1", name}, {"v3.5.0", "../" + name},
		{"v3.5.0", "https://example.org/" + name}, {"v3.5.0", "nohop-codex-3.5.0-windows-amd64.exe"},
	} {
		if got, err := updateLink(bad[0], bad[1], "linux", "amd64"); err == nil || got != "" {
			t.Errorf("unexpected link for %v: %q", bad, got)
		}
	}
}
