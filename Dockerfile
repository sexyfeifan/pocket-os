FROM node:22-alpine

WORKDIR /app

ARG VERSION=""
ENV APP_VERSION=${VERSION}
ENV NODE_ENV=production

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY server.js schedule.js sync-merge.js workflow.js timeline.js workbench.js workbench.css editor.js view.html viewer.js viewer.css index.html canbox.html manifest.json html2canvas.min.js ./
COPY draft-store.js canbox-model.js node-order.js ./
COPY backup-store.js calendar-export.js calendar-download.js ./
COPY bark-notify.js ./
COPY ai-guide.html ai-guide.css ai-guide.js ./
COPY forms.css publish-badge.css viewer-export.js schedule-image.js schedule-panorama.js tool-drawer.js ./
COPY schedule-calendar.js staff-model.js staff-server.js staff-display.js staff-ui.js staff-ui.css ./
COPY st-sync-model.js st-notice-recommendations.js st-sync-ui.js st-sync-ui.css ./
COPY schedule-preview.html schedule-preview.css schedule-preview.js ./
COPY import-model.js ./
COPY feishu-gantt-source.js feishu-gantt-project.js feishu-gantt-sync.js feishu-gantt-events.js ./
COPY feishu-gantt-ui.js feishu-gantt-ui.css ./
COPY icon-192.png icon-512.png apple-touch-icon.png favicon.ico ./
COPY icons ./icons
COPY vendor ./vendor
COPY tests ./tests
RUN npm run check
RUN mkdir -p /app/data/topics

ENV PORT=8080
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -q -O - "http://127.0.0.1:${PORT}/api/health" | grep -q '"ok":true' || exit 1

CMD ["node", "server.js"]
