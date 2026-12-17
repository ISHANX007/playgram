FROM node:22-alpine
WORKDIR /app
COPY package.json ./
COPY bin ./bin
COPY src ./src
RUN npm install -g . && addgroup -S playgram && adduser -S playgram -G playgram && mkdir /data && chown playgram:playgram /data
USER playgram
WORKDIR /data
# Put playgram.config.json and service-account.json in the mounted /data folder.
ENTRYPOINT ["playgram"]
CMD ["start"]
