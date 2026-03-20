package main

import (
	"flag"
	"fmt"
	"os"
	"strings"

	"filippo.io/age"
)

func main() {
	var (
		serverKeyFile string
		outputDir     string
		domain        string
	)
	flag.StringVar(&serverKeyFile, "server-key", "", "path to server's age public key file")
	flag.StringVar(&outputDir, "o", "", "output directory")
	flag.StringVar(&domain, "domain", "latch.example", "hosted reader domain")
	flag.Parse()

	inputs := flag.Args()
	if len(inputs) == 0 {
		fmt.Fprintln(os.Stderr, "usage: latch [--server-key FILE] [-o DIR] [--domain DOMAIN] <files or directories...>")
		os.Exit(1)
	}

	if serverKeyFile == "" {
		home, _ := os.UserHomeDir()
		serverKeyFile = home + "/.config/latch/server.pub"
	}

	if outputDir == "" {
		outputDir = "output"
	}

	if err := run(inputs, serverKeyFile, outputDir, domain); err != nil {
		fmt.Fprintln(os.Stderr, "error:", err)
		os.Exit(1)
	}
}

func run(inputs []string, serverKeyFile string, outputDir string, domain string) error {
	pubKeyData, err := os.ReadFile(serverKeyFile)
	if err != nil {
		return fmt.Errorf("reading server key: %w", err)
	}

	recipient, err := age.ParseX25519Recipient(strings.TrimSpace(string(pubKeyData)))
	if err != nil {
		return fmt.Errorf("parsing server key: %w", err)
	}

	recipients := []age.Recipient{recipient}

	if err := os.MkdirAll(outputDir, 0755); err != nil {
		return err
	}

	for _, input := range inputs {
		info, err := os.Stat(input)
		if err != nil {
			return err
		}
		if info.IsDir() {
			if err := encryptDir(input, outputDir, recipients); err != nil {
				return err
			}
		} else {
			if err := encryptFile(input, outputDir, recipients); err != nil {
				return err
			}
		}
	}

	return generateIndex(outputDir, domain)
}
