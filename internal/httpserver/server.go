package httpserver

import (
	"encoding/json"
	"io"
	"mime"
	"net/http"
	"path"
	"strings"
)

// Config configures the PaperSort static HTTP server.
// By design, there are NO upload, OCR, or PDF-processing endpoints.
type Config struct {
	StaticFS  http.FileSystem
	ModelsDir string
	BasePath  string
}

// NewHandler builds the HTTP handler with security headers, cache policies,
// optional /models/ static serving, and /healthz.
func NewHandler(cfg Config) http.Handler {
	_ = mime.AddExtensionType(".wasm", "application/wasm")
	_ = mime.AddExtensionType(".mjs", "application/javascript")
	_ = mime.AddExtensionType(".onnx", "application/octet-stream")

	mux := http.NewServeMux()

	mux.HandleFunc("/healthz", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		_ = json.NewEncoder(w).Encode(map[string]string{
			"status":  "ok",
			"service": "papersort",
			"mode":    "client-side-only",
		})
	})

	if cfg.ModelsDir != "" {
		modelServer := http.StripPrefix("/models/", http.FileServer(http.Dir(cfg.ModelsDir)))
		mux.Handle("/models/", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Method != http.MethodGet && r.Method != http.MethodHead {
				http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
				return
			}
			w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
			modelServer.ServeHTTP(w, r)
		}))
	}

	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			http.Error(w, "method not allowed: PaperSort is a static client-side app and accepts no uploads", http.StatusMethodNotAllowed)
			return
		}

		reqPath := path.Clean("/" + r.URL.Path)
		if reqPath == "/" {
			reqPath = "/index.html"
		}

		f, err := cfg.StaticFS.Open(reqPath)
		if err != nil {
			http.NotFound(w, r)
			return
		}
		defer f.Close()

		stat, err := f.Stat()
		if err != nil || stat.IsDir() {
			http.NotFound(w, r)
			return
		}

		// Cache policy: revalidate HTML; cache JS/CSS/WASM moderately
		if strings.HasSuffix(reqPath, ".html") {
			w.Header().Set("Cache-Control", "no-cache")
		} else {
			w.Header().Set("Cache-Control", "public, max-age=3600")
		}

		if rs, ok := f.(io.ReadSeeker); ok {
			http.ServeContent(w, r, stat.Name(), stat.ModTime(), rs)
			return
		}
		_, _ = io.Copy(w, f)
	})

	var handler http.Handler = mux
	if bp := strings.TrimRight(cfg.BasePath, "/"); bp != "" {
		handler = http.StripPrefix(bp, mux)
	}
	return withSecurityHeaders(handler)
}

func withSecurityHeaders(next http.Handler) http.Handler {
	// Restrictive CSP that allows local ES modules, Web Workers (blob:),
	// WASM execution (wasm-unsafe-eval), and pinned CDN libraries/models.
	const csp = "default-src 'self'; " +
		"script-src 'self' 'wasm-unsafe-eval' blob: https://cdn.jsdelivr.net https://unpkg.com; " +
		"worker-src 'self' blob:; " +
		"connect-src 'self' blob: data: https://cdn.jsdelivr.net https://unpkg.com https://huggingface.co https://*.hf.co; " +
		"img-src 'self' blob: data:; " +
		"style-src 'self' 'unsafe-inline'; " +
		"font-src 'self' data:; " +
		"object-src 'none'; " +
		"base-uri 'self'; " +
		"frame-ancestors 'none'"

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("X-Frame-Options", "DENY")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("Content-Security-Policy", csp)
		next.ServeHTTP(w, r)
	})
}
