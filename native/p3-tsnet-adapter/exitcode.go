package adapter

// Code is the final process exit code of the zeroos-p3 sidecar (M2). It is a
// small fixed enum; there is no protocol change. The parent logs the numeric
// code (and its stage name) only; Go/SDK error text stays discarded. Codes 1
// and 2 are deliberately unused so the old exit 2 stays distinct.
type Code uint8

const (
	CodeClean                 Code = 0  // clean stop (parent close, SIGINT/SIGTERM)
	CodeParentChannel         Code = 10 // fd 4 missing/broken, BOOT or READY write failed
	CodeConfig                Code = 11 // argv, config frame, runtime/adapter construction
	CodeStateLock             Code = 12 // selected state/writer lock could not be opened
	CodeStart                 Code = 13 // tsnet Start() or LocalClient failed
	CodeWaitDeadline          Code = 14 // 30 s Start()->listen-ok deadline expired
	CodeNeedsLogin            Code = 15 // State NeedsLogin or a non-empty BrowseToURL
	CodeNeedsMachineAuth      Code = 16 // State NeedsMachineAuth
	CodeStopped               Code = 17 // State Stopped or InUseOtherUser
	CodeErrMessage            Code = 18 // any ErrMessage before Running
	CodeWatch                 Code = 19 // WatchIPNBus failed, watch EOF/error
	CodeBaselineRefused       Code = 20 // strict baseline refused (incl. flip back from Running, patch, bad peer)
	CodeListen                Code = 21 // :443 Listen (or relay construction) failed
	CodePostReadyRefusal      Code = 22 // evidence refused/lost after the ready frame
	CodeRetirementUnconfirmed Code = 23 // runtime Close not confirmed; writer lock held until exit
)

// Stage is the fixed stage name the parent may log next to the code.
func (c Code) Stage() string {
	switch c {
	case CodeClean:
		return "clean-stop"
	case CodeParentChannel:
		return "parent-channel"
	case CodeConfig:
		return "config"
	case CodeStateLock:
		return "state-lock"
	case CodeStart:
		return "start"
	case CodeWaitDeadline:
		return "wait-deadline"
	case CodeNeedsLogin:
		return "needs-login"
	case CodeNeedsMachineAuth:
		return "needs-machine-auth"
	case CodeStopped:
		return "stopped"
	case CodeErrMessage:
		return "err-message"
	case CodeWatch:
		return "watch"
	case CodeBaselineRefused:
		return "baseline-refused"
	case CodeListen:
		return "listen"
	case CodePostReadyRefusal:
		return "post-ready-refusal"
	case CodeRetirementUnconfirmed:
		return "retirement-unconfirmed"
	}
	return ""
}
