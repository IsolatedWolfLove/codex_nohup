package main

import (
	"context"
	"errors"
	"testing"
	"testing/synctest"
	"time"
)

func TestCredentialCancellationIsScoped(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		app := newApp()
		app.startup(context.Background())
		cancelled := make(chan string, 2)
		emit := func(name string, data any) {
			if name == "credential:cancel" {
				cancelled <- data.(string)
			}
		}
		ctx, cancel := context.WithCancel(context.Background())
		defer cancel()
		timeout, expire := context.WithTimeout(context.Background(), time.Minute)
		defer expire()
		done := make(chan error, 3)
		for id, requestCtx := range map[string]context.Context{"a": ctx, "b": timeout, "c": context.Background()} {
			go func() {
				value, err := app.awaitCredential(requestCtx, credentialRequest{ID: id}, emit)
				if id == "c" && value != "response" {
					t.Errorf("other connection lost its answer: %q", value)
				}
				done <- err
			}()
		}
		synctest.Wait()
		cancel()
		if err := <-done; !errors.Is(err, context.Canceled) || <-cancelled != "a" {
			t.Fatalf("wrong cancellation: %v", err)
		}
		app.SubmitCredential("a", "late", false)
		app.SubmitCredential("c", "response", false)
		if err := <-done; err != nil {
			t.Fatal(err)
		}
		time.Sleep(time.Minute)
		if err := <-done; !errors.Is(err, context.DeadlineExceeded) || <-cancelled != "b" {
			t.Fatalf("wrong timeout: %v", err)
		}
		if len(app.credentials) != 0 {
			t.Fatal("stale credential requests")
		}
	})
}
