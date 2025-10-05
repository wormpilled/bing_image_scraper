// /home/user/tools/bing_img_scraper/index.js
const { chromium } = require('playwright');
const fs = require('fs-extra');
const axios = require('axios');
const crypto = require('crypto');
const path = require('path');

const DEFAULT_OUTPUT_DIR = 'scraped_images';
const SEARCH_URL = 'https://www.bing.com/images/search?q=';
const USER_AGENT = 'Mozilla/5.0 (X11; Linux x86_64; rv:141.0) Gecko/20100101 Firefox/141.0';

function log(msg) {
	const timestamp = new Date().toISOString();
	console.log(`[${timestamp}] ${msg}`);
}

function hashUrl(url) {
	return crypto.createHash('sha1').update(url).digest('hex').slice(0, 12);
}

async function downloadImage(url, dest) {
	try {
		log(`Downloading: ${url}`);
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
				log(`✓ Saved: ${path.basename(dest)}`);
				resolve(true);
			});
			writer.on('error', reject);
		});
	} catch (err) {
		log(`✗ Download failed: ${err.message}`);
		return false;
	}
}

async function scrapeImages(keyword, maxImages, baseOutputDir) {
	const query = encodeURIComponent(keyword);
	const url = `${SEARCH_URL}${query}`;
	
	const queryDir = path.join(baseOutputDir, keyword.replace(/\s+/g, '_'));
	fs.ensureDirSync(queryDir);
	
	const results = [];
	const downloadedUrls = new Set();
	
	log('='.repeat(60));
	log(`Starting scrape for: ${keyword}`);
	log(`Target: ${maxImages} images`);
	log(`Output directory: ${queryDir}`);
	log('='.repeat(60));
	
	const browser = await chromium.launch({ 
		headless: true
	});
	
	const context = await browser.newContext({
		userAgent: USER_AGENT,
		viewport: { width: 1920, height: 1080 }
	});
	
	const page = await context.newPage();
	
	log(`Navigating to Bing Images...`);
	await page.goto(url, { waitUntil: 'domcontentloaded' });
	await page.waitForTimeout(2000);
	
	// Click the first image
	log('Clicking first image...');
	const firstImage = await page.waitForSelector('a.iusc', { timeout: 10000 });
	await firstImage.click();
	
	// Wait for the iframe modal to appear
	log('Waiting for image modal...');
	const iframe = await page.waitForSelector('iframe#OverlayIFrame.insightsOverlay', { timeout: 10000 });
	
	// Get the iframe content
	const frame = await iframe.contentFrame();
	if (!frame) {
		throw new Error('Could not access iframe content');
	}
	
	log('Modal opened, starting download loop...');
	
	// Loop through images
	for (let i = 0; i < maxImages; i++) {
		try {
			log(`\n--- Image ${i + 1}/${maxImages} ---`);
			
			// Wait for the image to load
			await frame.waitForTimeout(1000);
			
			// Find the full-size image in the iframe
			const fullImageSelector = '#mainImageWindow img.nofocus';
			await frame.waitForSelector(fullImageSelector, { timeout: 10000 });
			
			const fullImageUrl = await frame.$eval(fullImageSelector, img => img.src);
			
			// Skip if we already downloaded this
			if (downloadedUrls.has(fullImageUrl)) {
				log(`Duplicate detected, skipping...`);
				await page.keyboard.press('ArrowRight');
				await frame.waitForTimeout(500);
				i--; // Decrement counter to ensure we still get maxImages
				continue;
			}
			
			log(`Found: ${fullImageUrl}`);
			
			// Download the image
			const hash = hashUrl(fullImageUrl);
			const ext = fullImageUrl.match(/\.(jpg|jpeg|png|webp|gif)(\?|$)/i)?.[1] || 'jpg';
			const filename = `${hash}.${ext}`;
			const filepath = path.join(queryDir, filename);
			
			const success = await downloadImage(fullImageUrl, filepath);
			
			if (success) {
				downloadedUrls.add(fullImageUrl);
				
				const metadata = {
					index: results.length,
					query: keyword,
					url: fullImageUrl,
					filepath: filepath,
					filename: filename,
					timestamp: new Date().toISOString()
				};
				
				results.push(metadata);
				log(`Progress: ${results.length}/${maxImages} downloaded`);
			}
			
			// Move to next image
			if (results.length < maxImages) {
				log('Pressing right arrow for next image...');
				await page.keyboard.press('ArrowRight');
				await frame.waitForTimeout(800);
			}
			
		} catch (err) {
			log(`Error on image ${results.length + 1}: ${err.message}`);
			
			// Try to recover by pressing right arrow
			try {
				await page.keyboard.press('ArrowRight');
				await frame.waitForTimeout(800);
			} catch (recoverErr) {
				log('Could not recover, stopping...');
				break;
			}
		}

		if (results.length >= maxImages) {
			log('Target number of images reached.');
			break;
		}
	}
	
	// Save all metadata
	const metaFile = path.join(queryDir, `metadata.json`);
	await fs.writeJson(metaFile, results, { spaces: 2 });
	log(`\nAll metadata saved: ${metaFile}`);
	
	await browser.close();
	
	log('='.repeat(60));
	log(`Scraping complete! Downloaded ${results.length} images.`);
	log('='.repeat(60));
	
	return results;
}

(async () => {
	const keyword = process.argv[2];
	const maxImages = parseInt(process.argv[3], 10) || 150;
	const outputDir = process.argv[4] || DEFAULT_OUTPUT_DIR;

	if (!keyword) {
		log('ERROR: Search keyword is required.');
		console.error('Usage: node index.js "your search query" [max_images] [output_directory]');
		process.exit(1);
	}

	try {
		await scrapeImages(keyword, maxImages, outputDir);
	} catch (err) {
		log(`FATAL ERROR: ${err.message}`);
		log(err.stack);
		process.exit(1);
	}
})();
