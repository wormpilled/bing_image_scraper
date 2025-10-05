#!/bin/bash
# /home/user/tools/bing_img_scraper/scrape.sh
# /home/user/.local/bin/image_scraper

# Set the terminal emulator to use.
TERMINAL="xfce4-terminal"

# Get the directory where the script is located to correctly source the node script.
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" &>/dev/null && pwd)"

# Use YAD to get user input for query, image count, and output directory.
yad_output=$(yad --form --center --width=450 --title="Image Scraper" \
    --field="Search Query:" "" \
    --field="Images to Download:NUM" "20!1..100!1" \
    --field="Output Directory:DIR" "${HOME}/Pictures/scraped_images")

# Exit if the user cancelled the dialog (exit code is not 0).
if [ $? -ne 0 ]; then
    echo "No input provided. Exiting."
    exit 0
fi

# Parse the YAD output. YAD uses '|' as a separator.
QUERY=$(echo "$yad_output" | awk -F'|' '{print $1}')
COUNT=$(echo "$yad_output" | awk -F'|' '{print $2}' | awk -F'.' '{print $1}')
OUTPUT_DIR=$(echo "$yad_output" | awk -F'|' '{print $3}')

# Exit if the search query is empty.
if [ -z "$QUERY" ]; then
    echo "No query entered. Exiting."
    exit 0
fi

# Command to be executed in the new terminal.
# We pass the query, count, and output directory to the node script.
# `read` keeps the terminal open after the script finishes for review.
EXEC_CMD="cd \"${SCRIPT_DIR}\" && node index.js \"${QUERY}\" \"${COUNT}\" \"${OUTPUT_DIR}\"; echo; read -p 'Scrape finished. Press Enter to close.'"

# Check if the chosen terminal is available and launch it.
if ! command -v "$TERMINAL" &>/dev/null; then
    echo "Error: '$TERMINAL' is not installed or not in your PATH." >&2
    echo "Please install it or change the TERMINAL variable in this script." >&2
    exit 1
fi

echo "Launching scraper in $TERMINAL for query: '$QUERY'"
# xfce4-terminal uses --title to set the window title and --command to execute.
$TERMINAL --title="Image Scraper: ${QUERY}" --command="bash -c '${EXEC_CMD}'" &
