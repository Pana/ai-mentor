import AVFoundation
import UIKit
import XCTest
@testable import LittleBearTutor

final class ImageCroppingTests: XCTestCase {
    private let start = CGRect(x: 0.2, y: 0.2, width: 0.5, height: 0.5)

    func testMoveStaysInsideImage() {
        let moved = CropMath.move(start, by: CGSize(width: 0.1, height: -0.1))
        XCTAssertEqual(moved.minX, 0.3, accuracy: 1e-9)
        XCTAssertEqual(moved.minY, 0.1, accuracy: 1e-9)
        XCTAssertEqual(moved.size, start.size)
        XCTAssertEqual(CropMath.move(start, by: CGSize(width: 2, height: -2)), CGRect(x: 0.5, y: 0, width: 0.5, height: 0.5))
    }

    func testResizeKeepsOppositeCornerAndLimits() {
        let grown = CropMath.resize(start, corner: .bottomRight, by: CGSize(width: 0.1, height: 0.2))
        XCTAssertEqual(grown.origin, start.origin)
        XCTAssertEqual(grown.maxX, 0.8, accuracy: 1e-9)
        XCTAssertEqual(grown.maxY, 0.9, accuracy: 1e-9)

        let clamped = CropMath.resize(start, corner: .topLeft, by: CGSize(width: -1, height: -1))
        XCTAssertEqual(clamped, CGRect(x: 0, y: 0, width: 0.7, height: 0.7))

        let tiny = CropMath.resize(start, corner: .topRight, by: CGSize(width: -1, height: 1))
        XCTAssertEqual(tiny.width, CropMath.minSide, accuracy: 1e-9)
        XCTAssertEqual(tiny.height, CropMath.minSide, accuracy: 1e-9)
        XCTAssertEqual(tiny.minX, start.minX, accuracy: 1e-9)
        XCTAssertEqual(tiny.maxY, start.maxY, accuracy: 1e-9)
    }

    func testCropUsesPixelCoordinates() throws {
        let image = solid(CGSize(width: 1000, height: 500))
        let cropped = try XCTUnwrap(ImageCropper.crop(image, to: CGRect(x: 0.5, y: 0, width: 0.5, height: 0.5)))
        XCTAssertEqual(cropped.cgImage?.width, 500)
        XCTAssertEqual(cropped.cgImage?.height, 250)
        XCTAssertNil(ImageCropper.crop(image, to: CGRect(x: 2, y: 2, width: 0.5, height: 0.5)))
    }

    func testRotatedCameraPhotoIsCroppedUpright() throws {
        // A landscape buffer flagged `.right` displays as portrait 500×1000, like an iPad held upright.
        let base = try XCTUnwrap(solid(CGSize(width: 1000, height: 500)).cgImage)
        let rotated = UIImage(cgImage: base, scale: 1, orientation: .right)
        XCTAssertEqual(rotated.size, CGSize(width: 500, height: 1000))
        let top = try XCTUnwrap(ImageCropper.crop(rotated, to: CGRect(x: 0, y: 0, width: 1, height: 0.5)))
        XCTAssertEqual(top.cgImage?.width, 500)
        XCTAssertEqual(top.cgImage?.height, 500)
        XCTAssertEqual(top.imageOrientation, .up)
    }

    func testExternalCameraPhotoTurnsClockwise() throws {
        // Left half red, right half blue: a quarter turn clockwise puts red on top.
        let format = UIGraphicsImageRendererFormat(); format.scale = 1
        let image = UIGraphicsImageRenderer(size: CGSize(width: 400, height: 200), format: format).image { context in
            UIColor.red.setFill(); context.fill(CGRect(x: 0, y: 0, width: 200, height: 200))
            UIColor.blue.setFill(); context.fill(CGRect(x: 200, y: 0, width: 200, height: 200))
        }
        let turned = ImageCropper.rotated(image, clockwise: 90)
        XCTAssertEqual(turned.size, CGSize(width: 200, height: 400))
        let top = try XCTUnwrap(ImageCropper.crop(turned, to: CGRect(x: 0, y: 0, width: 1, height: 0.5)))
        XCTAssertGreaterThan(try redness(top), 0.9)
        XCTAssertEqual(ImageCropper.rotated(image, clockwise: 180).size, image.size)
        XCTAssertEqual(ImageCropper.rotated(image, clockwise: 0).size, image.size)
    }

    func testExternalCameraRotationStaysAQuarterTurn() {
        XCTAssertEqual(ExternalCamera.normalized(0), 0)
        XCTAssertEqual(ExternalCamera.normalized(90), 90)
        XCTAssertEqual(ExternalCamera.normalized(360), 0)
        XCTAssertEqual(ExternalCamera.normalized(450), 90)
        XCTAssertEqual(ExternalCamera.normalized(-90), 270)
    }

    // Corners from real photos of an open booklet on a desk (1400×945, normalized, origin bottom left).
    private let segmented = PaperQuad(topLeft: CGPoint(x: 0.31, y: 0.88), topRight: CGPoint(x: 0.72, y: 0.88),
                                      bottomRight: CGPoint(x: 0.69, y: 0.45), bottomLeft: CGPoint(x: 0.32, y: 0.48))
    private let rectangle = PaperQuad(topLeft: CGPoint(x: 0.32, y: 0.87), topRight: CGPoint(x: 0.71, y: 0.88),
                                      bottomRight: CGPoint(x: 0.68, y: 0.46), bottomLeft: CGPoint(x: 0.32, y: 0.48))
    /// The same photo where the segmenter put the bottom-left corner 15% off: straightening it would cut off the page's bottom left.
    private let skewed = PaperQuad(topLeft: CGPoint(x: 0.31, y: 0.88), topRight: CGPoint(x: 0.72, y: 0.88),
                                   bottomRight: CGPoint(x: 0.69, y: 0.45), bottomLeft: CGPoint(x: 0.24, y: 0.62))
    private let aspect: CGFloat = 1400.0 / 945

    func testAgreeingDetectorsStraightenTheAccurateRectangle() {
        XCTAssertEqual(PaperCrop.plan(rectangle: rectangle, document: segmented, aspect: aspect), .straighten(rectangle.grown(by: 0.03)))
    }

    func testRectangleElsewhereFallsBackToThePage() {
        let desk = PaperQuad(topLeft: CGPoint(x: 0.0, y: 1.0), topRight: CGPoint(x: 0.6, y: 1.0),
                             bottomRight: CGPoint(x: 0.6, y: 0.4), bottomLeft: CGPoint(x: 0.0, y: 0.4))
        XCTAssertEqual(PaperCrop.plan(rectangle: desk, document: segmented, aspect: aspect), .straighten(segmented.grown(by: 0.06)))
        XCTAssertNil(PaperCrop.plan(rectangle: desk, document: nil, aspect: aspect), "a rectangle alone is not trusted")
    }

    func testOddOutlineIsCutAsABoxThatKeepsTheWholePage() throws {
        XCTAssertFalse(skewed.isPaperShaped(aspect: aspect))
        guard case .box(let box)? = PaperCrop.plan(rectangle: nil, document: skewed, aspect: aspect) else { return XCTFail("expected a box") }
        // Every real corner of the page is inside the cut.
        for corner in segmented.corners { XCTAssertTrue(box.contains(corner), "\(corner) cut off") }
    }

    func testTiltedPageIsPaperShaped() {
        // A 600×760 sheet turned 20° in a 1600×1200 photo.
        let turn = 20 * CGFloat.pi / 180, centre = CGPoint(x: 800, y: 600)
        let corners = [(-300, 380), (300, 380), (300, -380), (-300, -380)].map { (x: CGFloat, y: CGFloat) in
            CGPoint(x: (centre.x + x * cos(turn) - y * sin(turn)) / 1600, y: (centre.y + x * sin(turn) + y * cos(turn)) / 1200)
        }
        let quad = PaperQuad(topLeft: corners[0], topRight: corners[1], bottomRight: corners[2], bottomLeft: corners[3])
        XCTAssertTrue(quad.isPaperShaped(aspect: 1600.0 / 1200))
        XCTAssertEqual(PaperCrop.plan(rectangle: nil, document: quad, aspect: 1600.0 / 1200), .straighten(quad.grown(by: 0.06)))
    }

    func testNoPageOrAnOddSizedOneKeepsTheWholePhoto() {
        XCTAssertNil(PaperCrop.plan(rectangle: nil, document: nil, aspect: aspect))
        let tiny = PaperQuad(topLeft: CGPoint(x: 0.4, y: 0.6), topRight: CGPoint(x: 0.6, y: 0.6),
                             bottomRight: CGPoint(x: 0.6, y: 0.4), bottomLeft: CGPoint(x: 0.4, y: 0.4))
        XCTAssertNil(PaperCrop.plan(rectangle: nil, document: tiny, aspect: aspect), "too small to be a page")
        let whole = PaperQuad(topLeft: CGPoint(x: 0.02, y: 0.98), topRight: CGPoint(x: 0.98, y: 0.98),
                              bottomRight: CGPoint(x: 0.98, y: 0.02), bottomLeft: CGPoint(x: 0.02, y: 0.02))
        XCTAssertNil(PaperCrop.plan(rectangle: nil, document: whole, aspect: aspect), "already fills the picture")
    }

    func testStraightenedPageHasThePagesShape() throws {
        let photo = try XCTUnwrap(solid(CGSize(width: 1400, height: 945)).cgImage)
        let page = try XCTUnwrap(PaperCrop.straighten(photo, to: rectangle))
        // Longer top/bottom edge 0.39 × 1400 ≈ 546 px; longer side 0.42 × 945 ≈ 397 px.
        XCTAssertEqual(Double(page.width), 546, accuracy: 3)
        XCTAssertEqual(Double(page.height), 397, accuracy: 3)
        let box = try XCTUnwrap(PaperCrop.cut(photo, to: CGRect(x: 0.5, y: 0.5, width: 0.5, height: 0.5)))
        XCTAssertEqual([box.width, box.height], [700, 473])
    }

    func testBlankPhotoIsKeptWhole() {
        let photo = solid(CGSize(width: 800, height: 600))
        XCTAssertTrue(ImageCropper.paper(photo) === photo)
    }

    func testPhotoSizeIsTheBiggestUpToTwelveMegapixels() {
        let d = { (w: Int32, h: Int32) in CMVideoDimensions(width: w, height: h) }
        let pick = CameraController.photoDimensions([d(1920, 1080), d(3840, 2160), d(4032, 3024), d(8064, 6048)])
        XCTAssertEqual(pick.map { [$0.width, $0.height] }, [4032, 3024])
        XCTAssertEqual(CameraController.photoDimensions([d(8064, 6048)]).map { [$0.width, $0.height] }, [8064, 6048])
        XCTAssertNil(CameraController.photoDimensions([]))
    }

    func testDeskPagesKeepMorePixels() throws {
        let photo = solid(CGSize(width: 3840, height: 2160))
        let desk = try XCTUnwrap(PhotoStore.homeworkPhoto(photo, longSide: PhotoStore.deskLongSide))
        let phone = try XCTUnwrap(PhotoStore.homeworkPhoto(photo))
        XCTAssertEqual(UIImage(data: desk.jpeg)?.size.width, 2400)
        XCTAssertEqual(UIImage(data: phone.jpeg)?.size.width, 1400)
    }

    /// Share of red in the image's average colour.
    private func redness(_ image: UIImage) throws -> Double {
        let cg = try XCTUnwrap(image.cgImage)
        var pixel = [UInt8](repeating: 0, count: 4)
        let context = try XCTUnwrap(CGContext(data: &pixel, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4,
                                              space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        context.draw(cg, in: CGRect(x: 0, y: 0, width: 1, height: 1))
        return Double(pixel[0]) / Double(max(1, Int(pixel[0]) + Int(pixel[2])))
    }

    private func solid(_ size: CGSize) -> UIImage {
        let format = UIGraphicsImageRendererFormat(); format.scale = 1
        return UIGraphicsImageRenderer(size: size, format: format).image { context in
            UIColor.orange.setFill(); context.fill(CGRect(origin: .zero, size: size))
        }
    }
}
