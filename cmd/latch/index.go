package main

import (
	"fmt"
	"os"
	"path/filepath"
)

const indexTemplate = `<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><title>Encrypted Content</title></head>
<body>
<h1>This content is encrypted</h1>
<p>To read it, visit <a href="https://%s">%s</a> and log in.</p>
</body>
</html>
`

func generateIndex(outDir string, domain string) error {
	html := fmt.Sprintf(indexTemplate, domain, domain)
	return os.WriteFile(filepath.Join(outDir, "index.html"), []byte(html), 0644)
}
