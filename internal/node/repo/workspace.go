package repo

import (
	"context"
	"sync"

	"tmuxde/internal/protocol"
)

const (
	// summaryLimit caps the work trees one workspace request summarizes.
	// The rest come back without a summary and load when the browser asks.
	summaryLimit = 64
	// summaryWorkers bounds status runs across all workspace requests.
	summaryWorkers = 4
)

// workspace lists work trees under path with a short status for each. The
// requested directory gets no summary. The pane status already covers it.
// Summaries share one deadline. A root it cuts off stays without one.
func (s *Service) workspace(ctx context.Context, path string) (*protocol.RepoWorkspace, error) {
	base, err := s.checked(path)
	if err != nil {
		return nil, err
	}
	found, err := s.roots(ctx, base)
	if err != nil {
		return nil, err
	}
	result := &protocol.RepoWorkspace{
		Kind:      "workspace",
		Roots:     make([]protocol.RepoWorkspaceRoot, len(found.Roots)),
		Truncated: found.Truncated,
	}
	scan, cancel := context.WithTimeout(ctx, s.opts.Timeout)
	defer cancel()
	var wg sync.WaitGroup
	summarized := 0
	for i, root := range found.Roots {
		item := &result.Roots[i]
		item.Root = root
		if root == base || summarized >= summaryLimit {
			continue
		}
		summarized++
		wg.Go(func() {
			select {
			case s.summarySlots <- struct{}{}:
			case <-scan.Done():
				return
			}
			defer func() { <-s.summarySlots }()
			s.summarize(scan, item)
		})
	}
	wg.Wait()
	return result, ctx.Err()
}

// summarize fills the summary or error of one work tree. A canceled or
// expired context leaves both empty.
func (s *Service) summarize(ctx context.Context, item *protocol.RepoWorkspaceRoot) {
	repo, err := s.discover(ctx, item.Root)
	if err == nil && (repo == nil || repo.root != item.Root) {
		err = fail(msgMoved)
	}
	var status *protocol.RepoStatus
	if err == nil {
		status, err = s.status(ctx, repo)
	}
	if ctx.Err() != nil {
		return
	}
	if err != nil {
		message, _ := publicMessage(err)
		item.Error = &message
		return
	}
	item.Summary = &protocol.RepoSummary{
		Branch:    status.Branch,
		Changes:   float64(len(status.Entries)),
		Truncated: status.Truncated,
	}
}
