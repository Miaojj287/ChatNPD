import AppKit
import Foundation
import UniformTypeIdentifiers

private enum IconFailure: Error { case invalidInput, imageUnavailable, outputUnavailable }

private struct Request: Decodable {
    let path: String
    let size: Int
    let scaleFactor: Double
}

@main
private struct FileIconReader {
    @MainActor
    static func main() {
        do {
            let input = FileHandle.standardInput.readDataToEndOfFile()
            guard input.count <= 131_072 else { throw IconFailure.invalidInput }
            let request = try JSONDecoder().decode(Request.self, from: input)
            guard request.path.hasPrefix("/"), !request.path.contains("\0"),
                  request.path.utf8.count <= 32_768, [16, 32].contains(request.size),
                  request.scaleFactor.isFinite, request.scaleFactor >= 0.5,
                  request.scaleFactor <= 8 else { throw IconFailure.invalidInput }
            // Match the shipped Chromium macOS loader: resolve target content
            // type, then filename extension, then generic UTType.content.
            // An active download need not have created its target file yet.
            let fileURL = URL(fileURLWithPath: request.path)
            let resourceType = try? fileURL.resourceValues(forKeys: [.contentTypeKey]).contentType
            let contentType = resourceType ?? UTType(filenameExtension: fileURL.pathExtension) ?? .content
            let icon = NSWorkspace.shared.icon(for: contentType)
            let points = CGFloat(request.size)
            let pixels = Int(ceil(Double(request.size) * request.scaleFactor))
            guard icon.isValid, let bitmap = NSBitmapImageRep(
                bitmapDataPlanes: nil, pixelsWide: pixels, pixelsHigh: pixels,
                bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true,
                isPlanar: false, colorSpaceName: .deviceRGB,
                bytesPerRow: 0, bitsPerPixel: 0
            ), let context = NSGraphicsContext(bitmapImageRep: bitmap)
            else { throw IconFailure.imageUnavailable }
            bitmap.size = NSSize(width: points, height: points)
            let frame = NSRect(x: 0, y: 0, width: points, height: points)
            let transform = NSAffineTransform()
            transform.scale(by: CGFloat(request.scaleFactor))
            guard let representation = icon.bestRepresentation(for: frame, context: nil,
                hints: [.ctm: transform]) else { throw IconFailure.imageUnavailable }
            NSGraphicsContext.saveGraphicsState()
            NSGraphicsContext.current = context
            context.imageInterpolation = .high
            context.cgContext.scaleBy(x: CGFloat(request.scaleFactor), y: CGFloat(request.scaleFactor))
            let drawn = representation.draw(in: frame)
            context.flushGraphics()
            NSGraphicsContext.restoreGraphicsState()
            guard drawn else { throw IconFailure.imageUnavailable }
            guard let png = bitmap.representation(using: .png, properties: [:]),
                  png.count <= 1_048_576 else { throw IconFailure.outputUnavailable }
            FileHandle.standardOutput.write(png)
        } catch {
            // Paths and platform object descriptions stay out of error output.
            FileHandle.standardError.write(Data("Native file icon could not be read\n".utf8))
            exit(1)
        }
    }
}
