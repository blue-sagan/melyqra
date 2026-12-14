FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1

WORKDIR /app
COPY inference/requirements.txt /app/inference/requirements.txt
RUN pip install --no-cache-dir -r /app/inference/requirements.txt
COPY inference /app/inference

RUN useradd --system --uid 10003 --create-home inference
USER inference
EXPOSE 8090
CMD ["uvicorn", "inference.app:app", "--host", "0.0.0.0", "--port", "8090"]
