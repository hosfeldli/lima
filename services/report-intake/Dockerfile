# Lima's report intake on Cloud Run: Python's standard library plus the
# Cloud Storage client. Runs as a user without privileges.
FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt && useradd --system --no-create-home intake
COPY app.py .
USER intake
EXPOSE 8080
CMD ["python", "app.py"]
