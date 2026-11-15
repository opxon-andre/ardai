Self-signed certificate and public test-only private key for the local HTTPS
proxy regression tests. No production credentials; never use these for a real
service. Tests connect only to loopback and disable certificate verification
only on their own requests. Docker build context excludes the test directory.
