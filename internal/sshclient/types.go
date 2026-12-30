package sshclient

type ConnectInput struct {
	ProxyJumps      []SSHHost `json:"-"` // Resolved from the current config on every reconnect.
	Local           bool      `json:"local"`
	ConnectionID    string    `json:"connectionId"`
	PrivateKeyPaths []string  `json:"privateKeyPaths,omitempty"`
	ProxyJump       string    `json:"proxyJump,omitempty"`
	ProxyJumpKeys   []string  `json:"proxyJumpKeys,omitempty"`
	Alias           string    `json:"alias"`
	Host            string    `json:"host"`
	Port            int       `json:"port"`
	Username        string    `json:"username"`
	AuthMethod      string    `json:"authMethod"`
	Password        string    `json:"password"`
	PrivateKeyPath  string    `json:"privateKeyPath"`
	Passphrase      string    `json:"passphrase"`
	ProxyJumpHost   string    `json:"proxyJumpHost"`
	ProxyJumpPort   int       `json:"proxyJumpPort"`
	ProxyJumpUser   string    `json:"proxyJumpUser"`
	ProxyJumpKey    string    `json:"proxyJumpKey"`
}
type SSHHost struct {
	Identities []string `json:"identities,omitempty"`
	Alias      string   `json:"alias"`
	Host       string   `json:"host"`
	User       string   `json:"user,omitempty"`
	Port       int      `json:"port"`
	Identity   string   `json:"identity,omitempty"`
	ProxyJump  string   `json:"proxyJump,omitempty"`
}
type ConnectionInfo struct {
	InstanceID     string `json:"instanceId"`
	ServerIdentity string `json:"serverIdentity,omitempty"`
	ConnectionID   string `json:"connectionId"`
	Platform       string `json:"platform"`
	Backend        string `json:"backend"`
	Host           string `json:"host"`
}
type ConnectionProgress struct {
	ConnectionID string `json:"connectionId"`
	Phase        string `json:"phase"`
	Hop          int    `json:"hop"` // One-based jump index, or zero for the destination.
	Jumps        int    `json:"jumps"`
}
type PersistentSession struct {
	Name      string `json:"name"`
	Attached  bool   `json:"attached"`
	CreatedAt int64  `json:"createdAt,omitempty"`
	Windows   int    `json:"windows,omitempty"`
	Backend   string `json:"backend"`
}
type CreateSessionInput struct {
	ExistingOnly bool   `json:"existingOnly,omitempty"`
	ConnectionID string `json:"connectionId"`
	Name         string `json:"name"`
	Cwd          string `json:"cwd"`
	Cols         int    `json:"cols"`
	Rows         int    `json:"rows"`
}
type TerminalOpened struct {
	TerminalID  string `json:"terminalId"`
	SessionName string `json:"sessionName"`
	Backend     string `json:"backend"`
}

// AIStatus is the allowlist for a retained event. Times are Unix milliseconds
// from the same host as the hook.
type AIStatus struct {
	SessionName string `json:"sessionName"`
	Tool        string `json:"tool"`
	Phase       string `json:"phase"`
	EventID     string `json:"eventId"`
	At          int64  `json:"at"`
	Start       int64  `json:"start,omitempty"`
}

// Keep the additional fields off the high-frequency terminal data path.
type AIUpdate struct {
	InstanceID  string            `json:"instanceId,omitempty"`
	SessionName string            `json:"sessionName,omitempty"`
	EventID     string            `json:"eventId,omitempty"`
	At          int64             `json:"at,omitempty"`
	Start       int64             `json:"start,omitempty"`
	Snapshot    []AIStatus        `json:"snapshot,omitempty"`
	Health      map[string]string `json:"health,omitempty"`
}

// Data is base64 encoded so byte boundaries never corrupt UTF-8 terminal output.
type TerminalEvent struct {
	*AIUpdate
	View         string `json:"view,omitempty"`
	Through      uint64 `json:"through,omitempty"`
	MoreReplay   bool   `json:"moreReplay,omitempty"`
	ConnectionID string `json:"connectionId"`
	Type         string `json:"type"`
	TerminalID   string `json:"terminalId"`
	Data         string `json:"data,omitempty"`
	Replay       bool   `json:"replay,omitempty"`
	Tool         string `json:"tool,omitempty"`
	Phase        string `json:"phase,omitempty"`
	LatencyMS    int64  `json:"latencyMs,omitempty"`
	Message      string `json:"message,omitempty"`
}
