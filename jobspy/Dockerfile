FROM python:3.12-slim
RUN python -m venv /venv
ENV PATH=/venv/bin:$PATH PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1
RUN pip install --no-cache-dir python-jobspy==1.5.0
COPY server.py /app/server.py
USER 1000:1000
EXPOSE 8000
CMD ["python", "/app/server.py"]
