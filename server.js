const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const { exec } = require('child_process');
const { promisify } = require('util');
const { v4: uuidv4 } = require('uuid');
require('dotenv').config();

const app = express();
const execAsync = promisify(exec);

// Configuration
const PORT = process.env.PORT || 3000;
const UPLOAD_DIR = path.join(__dirname, 'uploads');
const TEMP_DIR = path.join(__dirname, 'temp');

// Create directories if they don't exist
[UPLOAD_DIR, TEMP_DIR].forEach(dir => {
    if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
    }
});

// Middleware
app.use(cors());
app.use(express.json());

// Serve static files
app.use('/uploads', express.static(UPLOAD_DIR));

// Utility function to validate YouTube URL
function isValidYouTubeURL(url) {
    const youtubeRegex = /^(https?:\/\/)?(www\.)?(youtube|youtu|youtube-nocookie|music\.youtube)\.(com|be)\//;
    return youtubeRegex.test(url);
}

// Utility function to sanitize filename
function sanitizeFilename(filename) {
    return filename
        .replace(/[^a-zA-Z0-9_\-. ]/g, '_')
        .replace(/\s+/g, '_')
        .substring(0, 100);
}

// Health check endpoint
app.get('/api/health', (req, res) => {
    res.json({ status: 'ok', message: 'Server is running' });
});

// Diagnostic endpoint to check environment
app.get('/api/test-env', async (req, res) => {
    const results = {};
    try {
        const { stdout: ytdlpVer } = await execAsync('yt-dlp --version');
        results.ytdlp = { status: 'ok', version: ytdlpVer.trim() };
    } catch (e) { results.ytdlp = { status: 'error', error: e.message }; }

    try {
        const { stdout: ffmpegVer } = await execAsync('ffmpeg -version');
        results.ffmpeg = { status: 'ok', version: ffmpegVer.split('\n')[0] };
    } catch (e) { results.ffmpeg = { status: 'error', error: e.message }; }

    try {
        const { stdout: nodeVer } = await execAsync('node --version');
        results.node = { status: 'ok', version: nodeVer.trim() };
    } catch (e) { results.node = { status: 'error', error: e.message }; }

    res.json(results);
});

// Get video info endpoint
app.post('/api/video-info', async (req, res) => {
    try {
        const { url } = req.body;
        if (!url || !isValidYouTubeURL(url)) {
            return res.status(400).json({ error: 'Invalid YouTube URL' });
        }

        const cookiesPath = path.join(__dirname, 'cookies.txt');
        const cookiesFlag = fs.existsSync(cookiesPath) ? `--cookies "${cookiesPath}"` : '';
        const command = `yt-dlp ${cookiesFlag} --js-runtimes "node" --dump-json --no-warnings "${url}"`;
        
        const { stdout } = await execAsync(command, { timeout: 30000 });
        const videoInfo = JSON.parse(stdout);

        res.json({
            success: true,
            title: videoInfo.title || 'YouTube Audio',
            duration: videoInfo.duration || 0,
            thumbnail: videoInfo.thumbnail || '',
            videoId: videoInfo.id || '',
        });
    } catch (error) {
        console.error('Video info error:', error);
        res.status(500).json({ 
            error: 'Failed to fetch video information',
            details: error.message 
        });
    }
});

// Convert and download endpoint
app.post('/api/convert', async (req, res) => {
    const conversionId = uuidv4();
    const tempFile = path.join(TEMP_DIR, `${conversionId}.%(ext)s`);
    const finalMp3 = path.join(UPLOAD_DIR, `${conversionId}.mp3`);

    try {
        const { url, title } = req.body;
        if (!url || !isValidYouTubeURL(url)) {
            return res.status(400).json({ error: 'Invalid YouTube URL' });
        }

        console.log(`[${conversionId}] Step 1: Downloading best audio...`);
        const cookiesPath = path.join(__dirname, 'cookies.txt');
        const cookiesFlag = fs.existsSync(cookiesPath) ? `--cookies "${cookiesPath}"` : '';
        
        // Step 1: Download only (best audio)
        // Using a more specific JS runtime path if node is not in default PATH for the shell
        const downloadCommand = `yt-dlp ${cookiesFlag} --js-runtimes "node" -f "bestaudio/best" --no-playlist --no-check-certificates --no-warnings -o "${tempFile}" "${url}"`;
        await execAsync(downloadCommand, { timeout: 300000 });

        // Find the downloaded file (it could be .webm, .m4a, etc.)
        const files = fs.readdirSync(TEMP_DIR);
        const downloadedFile = files.find(f => f.startsWith(conversionId));
        if (!downloadedFile) throw new Error('Download failed: No file found');
        
        const inputPath = path.join(TEMP_DIR, downloadedFile);
        console.log(`[${conversionId}] Step 2: Converting ${downloadedFile} to MP3 using FFmpeg...`);

        // Step 2: Manual conversion using FFmpeg
        const ffmpegCommand = `ffmpeg -i "${inputPath}" -vn -ab 192k -ar 44100 -y "${finalMp3}"`;
        await execAsync(ffmpegCommand, { timeout: 300000 });

        // Cleanup temp file
        if (fs.existsSync(inputPath)) fs.unlinkSync(inputPath);

        // Verify final file
        if (!fs.existsSync(finalMp3)) throw new Error('FFmpeg failed to create MP3 file');

        const stats = fs.statSync(finalMp3);
        const filename = sanitizeFilename(title || 'audio') + '.mp3';

        console.log(`[${conversionId}] Success! Final size: ${stats.size}`);

        res.json({
            success: true,
            downloadUrl: `/uploads/${conversionId}.mp3`,
            filename: filename,
            fileSize: stats.size,
            conversionId: conversionId,
        });

    } catch (error) {
        console.error(`[${conversionId}] ERROR:`, error);
        
        // Cleanup on failure
        if (fs.existsSync(finalMp3)) fs.unlinkSync(finalMp3);
        
        res.status(500).json({ 
            error: 'Conversion failed',
            details: error.message,
            stack: process.env.NODE_ENV === 'development' ? error.stack : undefined
        });
    }
});

// Download endpoint
app.get('/api/download/:conversionId', (req, res) => {
    const { conversionId } = req.params;
    const { filename } = req.query;
    const filepath = path.join(UPLOAD_DIR, `${conversionId}.mp3`);

    if (!fs.existsSync(filepath)) {
        return res.status(404).json({ error: 'File not found' });
    }

    res.download(filepath, filename || 'audio.mp3');
});

// Start server
app.listen(PORT, async () => {
    console.log(`🚀 Backend running on port ${PORT}`);
    
    // Auto-update yt-dlp on startup
    try {
        await execAsync('yt-dlp -U');
        console.log('yt-dlp is up to date');
    } catch (e) {
        console.warn('yt-dlp update skipped');
    }
});
