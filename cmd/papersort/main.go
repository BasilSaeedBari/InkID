package main

import (
	"context"
	"flag"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"papersort/internal/httpserver"
	"papersort/internal/webassets"
)

func main() {
	var (
		addr      = flag.String("addr", ":8080", "HTTP listen address (e.g. :8080 or 127.0.0.1:8080)")
		devDir    = flag.String("dev-dir", "", "Optional local directory to serve frontend assets from instead of embedded dist/")
		modelsDir = flag.String("models-dir", "", "Optional local directory of pinned ONNX/tokenizer files to serve at /models/")
		basePath  = flag.String("base-path", "", "Optional URL base path prefix (e.g. /papersort)")
	)
	flag.Parse()

	var staticFS http.FileSystem
	if *devDir != "" {
		log.Printf("PaperSort: serving frontend assets from local directory: %s", *devDir)
		staticFS = http.Dir(*devDir)
	} else {
		fsys, err := webassets.DistFS()
		if err != nil {
			log.Fatalf("failed to load embedded web assets: %v", err)
		}
		staticFS = http.FS(fsys)
	}

	cfg := httpserver.Config{
		StaticFS:  staticFS,
		ModelsDir: *modelsDir,
		BasePath:  *basePath,
	}

	srv := &http.Server{
		Addr:              *addr,
		Handler:           httpserver.NewHandler(cfg),
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       60 * time.Second,
	}

	errCh := make(chan error, 1)
	go func() {
		log.Printf("PaperSort static server listening on http://localhost%s (all PDF processing runs locally in the browser)", *addr)
		if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			errCh <- err
		}
	}()

	stop := make(chan os.Signal, 1)
	signal.Notify(stop, syscall.SIGINT, syscall.SIGTERM)

	select {
	case err := <-errCh:
		log.Fatalf("server error: %v", err)
	case sig := <-stop:
		log.Printf("received signal %s, shutting down gracefully...", sig)
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := srv.Shutdown(ctx); err != nil {
			log.Printf("shutdown error: %v", err)
		}
	}
}
