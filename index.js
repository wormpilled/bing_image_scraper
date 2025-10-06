// /home/user/tools/bing_img_scraper/index.js
const { chromium } = require('playwright');
const fs = require('fs-extra');
const axios = require('axios');
const crypto = require('crypto');
const path = require('path');
const pLimit = require('p-limit');
const yargs = require('yargs/yargs');
const { hideBin } = require('yargs/helpers');

const DEFAULT_OUTPUT_DIR = 'scraped_images';
const SEARCH_URL = 'https://www.bing.com/images/search?q=';
const USER_AGENT = 'Mozilla/5.0 (X11; Linux x86_64; rv:141.0) Gecko/20100101 Firefox/141.0';
const CONCURRENT_DOWNLOADS = 10;

function log(msg) {
    const timestamp = new Date().toISOString();
    console.log(`[${timestamp}] ${msg}`);
}

function hashUrl(url) {
    return crypto.createHash('sha1').update(url).digest('hex').slice(0, 12);
}

async function setupBrowser() {
    log('Launching browser...');
    const browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({
        userAgent: USER_AGENT,
        viewport: { width: 1920, height: 1080 }
    });
    const page = await context.newPage();
    return { browser, page };
}

async function navigateToSearchResults(page, keyword) {
    const query = encodeURIComponent(keyword);
    const url = `${SEARCH_URL}${query}`;
    log(`Navigating to Bing Images: ${url}`);
    await page.goto(url, { waitUntil: 'domcontentloaded' });
}

async function openImageModal(page) {
    log('Clicking first image to open modal...');
    const firstImage = await page.waitForSelector('a.iusc', { timeout: 10000 });
    await firstImage.click();
    const iframe = await page.waitForSelector('iframe#OverlayIFrame.insightsOverlay', { timeout: 10000 });
    const frame = await iframe.contentFrame();
    if (!frame) {
        throw new Error('Could not access iframe content');
    }
    log('Image modal opened.');
    return frame;
}

async function collectImageUrls(page, frame, maxImages) {
    log(`Starting to collect up to ${maxImages} image URLs...`);
    const urls = new Set();
    const fullImageSelector = '#mainImageWindow img.nofocus';
    let consecutiveFailures = 0;
    const MAX_FAILURES = 5; // To prevent infinite loops if we get stuck

    try {
        // Wait for the first image to be ready
        await frame.waitForSelector(fullImageSelector, { state: 'visible', timeout: 10000 });
        let currentImageUrl = await frame.$eval(fullImageSelector, img => img.src);
        urls.add(currentImageUrl);
        log(`Collected URL ${urls.size}/${maxImages}: ${currentImageUrl}`);

        while (urls.size < maxImages && consecutiveFailures < MAX_FAILURES) {
            const previousImageUrl = currentImageUrl;

            // Move to the next image
            await page.keyboard.press('ArrowRight');

            try {
                // Wait for the image src to change
                await frame.waitForFunction(
                    (args) => {
                        const { selector, prevUrl } = args;
                        const currentImg = document.querySelector(selector);
                        // Wait for src to be non-empty and different from the previous one
                        return currentImg && currentImg.src && currentImg.src !== prevUrl;
                    },
                    { selector: fullImageSelector, prevUrl: previousImageUrl },
                    { timeout: 10000 }
                );

                currentImageUrl = await frame.$eval(fullImageSelector, img => img.src);

                if (urls.has(currentImageUrl)) {
                    log(`Warning: Duplicate image URL detected. Might be at the end of the gallery.`);
                    consecutiveFailures++;
                } else {
                    urls.add(currentImageUrl);
                    log(`Collected URL ${urls.size}/${maxImages}: ${currentImageUrl}`);
                    consecutiveFailures = 0; // Reset on success
                }
            } catch (waitError) {
                log(`Warning: Timed out waiting for new image. Assuming end of gallery.`);
                consecutiveFailures++;
            }
        }
    } catch (error) {
        log(`Error: Stopped collecting URLs. ${error.message}`);
    }

    if (consecutiveFailures >= MAX_FAILURES) {
        log(`Warning: Exiting collection after ${MAX_FAILURES} consecutive duplicates or errors.`);
    }

    return Array.from(urls);
}

async function downloadImage(url, dest, index, query) {
    try {
        const response = await axios({
            url,
            responseType: 'stream',
            timeout: 15000,
            maxRedirects: 5
        });
        const writer = fs.createWriteStream(dest);
        response.data.pipe(writer);
        return new Promise((resolve, reject) => {
            writer.on('finish', () => {
                log(`✓ Downloaded: ${path.basename(dest)}`);
                resolve({
                    index,
                    query,
                    url,
                    filepath: dest,
                    filename: path.basename(dest),
                    timestamp: new Date().toISOString()
                });
            });
            writer.on('error', (err) => {
                log(`✗ Write error for ${url}: ${err.message}`);
                fs.unlink(dest, () => {}); // Clean up failed download
                reject(err);
            });
        });
    } catch (err) {
        log(`✗ Download failed for ${url}: ${err.message}`);
        return null; // Return null on failure
    }
}

async function downloadAllImages(imageUrls, queryDir, keyword) {
    log(`Starting concurrent download of ${imageUrls.length} images with a limit of ${CONCURRENT_DOWNLOADS}...`);
    const limit = pLimit(CONCURRENT_DOWNLOADS);

    const downloadPromises = imageUrls.map((url, index) => {
        const hash = hashUrl(url);
        const ext = url.match(/\.(jpg|jpeg|png|webp|gif)(\?|$)/i)?.[1] || 'jpg';
        const filename = `${hash}.${ext}`;
        const filepath = path.join(queryDir, filename);
        return limit(() => downloadImage(url, filepath, index, keyword));
    });

    const results = await Promise.all(downloadPromises);

    const successfulDownloads = results.filter(result => result !== null);

    log(`${successfulDownloads.length}/${imageUrls.length} images downloaded successfully.`);
    return successfulDownloads;
}


async function saveMetadata(results, queryDir) {
    if (results.length > 0) {
        const metaFile = path.join(queryDir, `metadata.json`);
        await fs.writeJson(metaFile, results, { spaces: 2 });
        log(`\nAll metadata saved: ${metaFile}`);
    } else {
        log('No images downloaded, so no metadata to save.');
    }
}

async function run({ keyword, maxImages, outputDir }) {
    const queryDir = path.join(outputDir, keyword.replace(/\s+/g, '_'));
    fs.ensureDirSync(queryDir);

    log('='.repeat(60));
    log(`Starting scrape for: ${keyword}`);
    log(`Target: ${maxImages} images`);
    log(`Output directory: ${queryDir}`);
    log('='.repeat(60));

    let browser;
    try {
        const { browser: b, page } = await setupBrowser();
        browser = b;

        await navigateToSearchResults(page, keyword);
        const frame = await openImageModal(page);
        const imageUrls = await collectImageUrls(page, frame, maxImages);
        const downloadedResults = await downloadAllImages(imageUrls, queryDir, keyword);
        await saveMetadata(downloadedResults, queryDir);

        log('='.repeat(60));
        log(`Scraping complete! Downloaded ${downloadedResults.length} images.`);
        log('='.repeat(60));
    } catch (err) {
        log(`FATAL ERROR: ${err.message}`);
        log(err.stack);
        process.exit(1);
    } finally {
        if (browser) {
            await browser.close();
            log('Browser closed.');
        }
    }
}

function parseArguments() {
    return yargs(hideBin(process.argv))
        .usage('Usage: node $0 <keyword> [options]')
        .command('$0 <keyword>', 'Scrape images from Bing for a given keyword', (yargs) => {
            yargs.positional('keyword', {
                describe: 'The search term to scrape images for',
                type: 'string'
            });
        })
        .option('n', {
            alias: 'max-images',
            describe: 'Maximum number of images to download',
            type: 'number',
            default: 150
        })
        .option('o', {
            alias: 'output-dir',
            describe: 'Directory to save the scraped images and metadata',
            type: 'string',
            default: DEFAULT_OUTPUT_DIR
        })
        .demandCommand(1, 'You must provide a keyword to search for.')
        .help('h')
        .alias('h', 'help')
        .argv;
}


(async () => {
    const argv = parseArguments();
    await run({
        keyword: argv.keyword,
        maxImages: argv.maxImages,
        outputDir: argv.outputDir
    });
})();