"use strict";

function nonEmptyImage(image) {
  if (!image || typeof image.isEmpty !== "function" || image.isEmpty()) {
    throw new Error("Browser screenshot is empty");
  }
  return image;
}

async function copyPageScreenshot(contents, clipboard) {
  const image = nonEmptyImage(await contents.capturePage());
  clipboard.writeImage(image);
}

module.exports = { nonEmptyImage, copyPageScreenshot };
