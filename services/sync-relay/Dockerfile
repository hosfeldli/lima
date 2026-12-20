# Lima's sync relay in a container (an alternative to the systemd unit that
# deploy.sh installs): Python's standard library only, as a user without
# privileges, its database in /data.
FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 RELAY_DB=/data/relay.db HOST=0.0.0.0 PORT=8080
RUN useradd --system --no-create-home relay && mkdir /data && chown relay /data
WORKDIR /app
COPY relay.py .
USER relay
VOLUME /data
EXPOSE 8080
CMD ["python", "relay.py"]
