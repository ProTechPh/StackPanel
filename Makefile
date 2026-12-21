# StackPanel developer tasks
.PHONY: help api web agent cli test build vet
help:
	@echo "make api    - run API on :8080 (demo seed)"
	@echo "make web    - run web dev server on :5173"
	@echo "make test   - Go tests (api + agent)"
	@echo "make build  - build api, agent, cli and web"
api:
	cd apps/api && go run .
web:
	cd apps/web && npm run dev
agent:
	cd agents/stackpanel-agent && go run . metrics
test:
	cd apps/api && go vet ./... && go test ./...
	cd agents/stackpanel-agent && go vet ./... && go test ./...
	cd apps/cli && go vet ./...
build:
	cd apps/api && go build -o ../../bin/stackpanel-api .
	cd agents/stackpanel-agent && go build -o ../../bin/stackpanel-agent .
	cd apps/cli && go build -o ../../bin/stackpanel .
	cd apps/web && npm run build
