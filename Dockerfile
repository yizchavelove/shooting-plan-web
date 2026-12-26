FROM python:3.12-alpine
WORKDIR /app
COPY server.py seed_data.py byok.py ./
COPY static ./static
RUN mkdir -p /data/uploads && adduser -D app && chown -R app /app /data
USER app
ENV HOST=0.0.0.0 PORT=8080 DB_PATH=/data/app.db
EXPOSE 8080
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8080/healthz >/dev/null 2>&1 || exit 1
CMD ["python3", "server.py"]
