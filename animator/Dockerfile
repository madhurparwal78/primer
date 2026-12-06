# Official Manim Community image (= :stable at time of writing): ships LaTeX, ffmpeg and
# a root-owned venv at /opt/venv (uv-made, no pip) with manim installed. The service itself is stdlib only;
# pytest is added to the same venv so tests run inside the image.
FROM manimcommunity/manim:v0.22.1
USER root
RUN pip --python /opt/venv/bin/python install --no-cache-dir "pytest>=8,<10"
WORKDIR /srv/animator
COPY validate.py server.py PROMPT.md ./
COPY tests ./tests
USER manimuser
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
EXPOSE 8090
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD python -c "import urllib.request,sys;sys.exit(urllib.request.urlopen('http://127.0.0.1:8090/health',timeout=3).status!=200)"
CMD ["python", "server.py"]
