.PHONY: fmt lint test check dashboard-test dashboard-build inference-test up down

fmt:
	cargo fmt --all -- --check

lint:
	cargo clippy --workspace --all-targets -- -D warnings

test:
	cargo test --workspace
	python -m pytest inference
	cd dashboard && npm test -- --run

check: fmt lint test
	cd dashboard && npm run build

dashboard-test:
	cd dashboard && npm test -- --run

dashboard-build:
	cd dashboard && npm run build

inference-test:
	python -m pytest inference

up:
	docker compose up --build

down:
	docker compose down
