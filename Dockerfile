# Use a more complete Node.js image
FROM node:20-bookworm-slim

# Install system dependencies
RUN apt-get update && apt-get install -y \
    python3 \
    python3-pip \
    ffmpeg \
    curl \
    ca-certificates \
    && apt-get clean \
    && rm -rf /var/lib/apt/lists/*

# Ensure node is available for yt-dlp's JS runtime
RUN ln -s /usr/local/bin/node /usr/bin/node || true

# Install yt-dlp
RUN curl -L https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp -o /usr/local/bin/yt-dlp \
    && chmod a+rx /usr/local/bin/yt-dlp

# Set working directory
WORKDIR /app

# Copy package files
COPY package*.json ./
RUN npm install

# Copy application code
COPY . .

# Create directories with proper permissions
RUN mkdir -p uploads temp && chmod 777 uploads temp

# Expose port
EXPOSE 3000

# Start
CMD ["node", "server.js"]
