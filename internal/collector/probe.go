package collector

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"time"

	"github.com/fabianoflorentino/seraph/internal/catalog"
	"github.com/fabianoflorentino/seraph/internal/state"
)

// probeDrainBytes caps how much of a probe body is read before closing the
// connection, so a chatty endpoint cannot dominate a collection run.
const probeDrainBytes = 4 << 10

func (c *Collector) fetchProbe(ctx context.Context, source catalog.Source) (observation, error) {
	ctx, cancel := context.WithTimeout(ctx, c.timeout)
	defer cancel()

	request, err := http.NewRequestWithContext(ctx, http.MethodGet, source.URL, nil)
	if err != nil {
		return observation{}, fmt.Errorf("build probe request: %w", err)
	}

	request.Header.Set("User-Agent", c.userAgent)

	start := time.Now()

	response, err := c.client.Do(request)
	if err != nil {
		return observation{}, fmt.Errorf("request probe: %w", err)
	}

	defer func() { _ = response.Body.Close() }()

	latency := time.Since(start)

	_, _ = io.Copy(io.Discard, io.LimitReader(response.Body, probeDrainBytes))

	switch code := response.StatusCode; {
	case code >= http.StatusOK && code < http.StatusMultipleChoices:
		return observation{status: state.StatusOperational, latency: latency}, nil
	case code >= http.StatusInternalServerError:
		return observation{status: state.StatusDegraded, latency: latency}, nil
	default:
		return observation{}, &httpError{code: code}
	}
}
