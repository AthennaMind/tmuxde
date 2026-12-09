package protocol

import "regexp"

// Hub requests, ported from ui/src/protocol/hub.ts. A browser asks the hub
// for its own data with hub:request on channel H and gets one hub:result
// with the same request ID. The messages live in the client and server
// packages. This file holds what both sides share.

// Operations of hub:request, in the order of the Zod union. Each one has
// its own request fields and its own result body.
const (
	// HubOpMachinesList reads the machine inventory.
	HubOpMachinesList = "machines:list"
	// HubOpDocumentGet reads a user document.
	HubOpDocumentGet = "document:get"
	// HubOpDocumentPut replaces a user document when ifMatch matches.
	HubOpDocumentPut = "document:put"
	// HubOpUpdatesStatus reads update inventory, the last check and the
	// current job. It never asks GitHub.
	HubOpUpdatesStatus = "updates:status"
	// HubOpUpdatesCheck looks up the latest stable release.
	HubOpUpdatesCheck = "updates:check"
	// HubOpUpdatesStart starts an update job from the checked snapshot.
	HubOpUpdatesStart = "updates:start"
	// HubOpUpdatesJob reads the current job.
	HubOpUpdatesJob = "updates:job"
	// HubOpUpdatesCancel cancels a job or cleans up an interrupted one.
	HubOpUpdatesCancel = "updates:cancel"
	// HubOpFileTicket mints a ticket for GET /file on one file ID of one
	// machine.
	HubOpFileTicket = "file:ticket"
)

// HubOps lists every operation, in the order of the Zod union.
var HubOps = []string{
	HubOpMachinesList,
	HubOpDocumentGet,
	HubOpDocumentPut,
	HubOpUpdatesStatus,
	HubOpUpdatesCheck,
	HubOpUpdatesStart,
	HubOpUpdatesJob,
	HubOpUpdatesCancel,
	HubOpFileTicket,
}

// HubDocumentNames are the user documents, in the order of
// USER_DOCUMENT_NAMES in ui/src/protocol/userDocuments.ts.
// internal/hub/settings stores them.
var HubDocumentNames = []string{"settings", "keybindings", "themes"}

// HubUpdateIDPattern is the format of update job, snapshot and component
// IDs, as internal/update checks them.
var HubUpdateIDPattern = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,80}$`)

// Hub request limits.
const (
	// HubRequestIDMax is the longest request ID.
	HubRequestIDMax = 128
	// HubIfMatchMax is the longest ifMatch of document:put.
	HubIfMatchMax = 256
	// HubUpdateTargetsMax is the most components one job updates.
	HubUpdateTargetsMax = 64
	// HubErrorCodeMax is the longest error code.
	HubErrorCodeMax = 64
	// HubETagMax is the longest document ETag.
	HubETagMax = 80
)
