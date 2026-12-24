.PHONY: up down logs test backend-shell frontend-shell phase0-check gpu-up

up:
	docker compose up --build

down:
	docker compose down

logs:
	docker compose logs -f --tail=200

gpu-up:
	docker compose -f docker-compose.yml -f docker-compose.gpu.yml up --build

test:
	cd backend && python -m pytest -q

phase0-check:
	bash scripts/phase0_check.sh

backend-shell:
	docker compose exec backend bash

frontend-shell:
	docker compose exec frontend sh
