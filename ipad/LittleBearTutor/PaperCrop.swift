import CoreGraphics
import CoreImage
import Vision

/// The four corners of a sheet of paper in a photo, normalized (0...1) with the origin at the bottom left, as Vision
/// and Core Image use them.
struct PaperQuad: Equatable {
    var topLeft: CGPoint
    var topRight: CGPoint
    var bottomRight: CGPoint
    var bottomLeft: CGPoint

    init(topLeft: CGPoint, topRight: CGPoint, bottomRight: CGPoint, bottomLeft: CGPoint) {
        self.topLeft = topLeft; self.topRight = topRight; self.bottomRight = bottomRight; self.bottomLeft = bottomLeft
    }

    init(_ observation: VNRectangleObservation) {
        self.init(topLeft: observation.topLeft, topRight: observation.topRight,
                  bottomRight: observation.bottomRight, bottomLeft: observation.bottomLeft)
    }

    /// Clockwise from the top left.
    var corners: [CGPoint] { [topLeft, topRight, bottomRight, bottomLeft] }

    /// Share of the photo the quad covers (shoelace formula).
    var area: CGFloat {
        let p = corners
        let twice = (0..<4).reduce(CGFloat(0)) { sum, i in
            let a = p[i], b = p[(i + 1) % 4]
            return sum + a.x * b.y - b.x * a.y
        }
        return abs(twice) / 2
    }

    /// The smallest upright box holding the whole quad.
    var bounds: CGRect {
        let xs = corners.map(\.x), ys = corners.map(\.y)
        return CGRect(x: xs.min()!, y: ys.min()!, width: xs.max()! - xs.min()!, height: ys.max()! - ys.min()!)
    }

    /// Pushed out from its centre by `margin` of its own size (0.04 → 4% bigger each way), kept inside the photo.
    func grown(by margin: CGFloat) -> PaperQuad {
        let p = corners
        let centre = CGPoint(x: p.map(\.x).reduce(0, +) / 4, y: p.map(\.y).reduce(0, +) / 4)
        func push(_ point: CGPoint) -> CGPoint {
            CGPoint(x: min(1, max(0, centre.x + (point.x - centre.x) * (1 + margin))),
                    y: min(1, max(0, centre.y + (point.y - centre.y) * (1 + margin))))
        }
        return PaperQuad(topLeft: push(topLeft), topRight: push(topRight), bottomRight: push(bottomRight), bottomLeft: push(bottomLeft))
    }

    /// Whether it looks like a sheet of paper seen from above, in a photo `aspect` (width / height) wide: every corner
    /// within `angle` degrees of square, and each pair of opposite sides within `ratio` of each other. A misplaced
    /// corner breaks one of these, and straightening such a quad would cut part of the page off.
    func isPaperShaped(aspect: CGFloat, angle: CGFloat = 15, ratio: CGFloat = 0.8) -> Bool {
        let p = corners.map { CGPoint(x: $0.x * aspect, y: $0.y) }   // square pixels
        func length(_ a: CGPoint, _ b: CGPoint) -> CGFloat { hypot(a.x - b.x, a.y - b.y) }
        let sides = (0..<4).map { length(p[$0], p[($0 + 1) % 4]) }
        guard sides.allSatisfy({ $0 > 0 }) else { return false }
        guard min(sides[0], sides[2]) / max(sides[0], sides[2]) >= ratio,
              min(sides[1], sides[3]) / max(sides[1], sides[3]) >= ratio else { return false }
        let limit = cos((90 - angle) * .pi / 180)
        return (0..<4).allSatisfy { i in
            let corner = p[i], prev = p[(i + 3) % 4], next = p[(i + 1) % 4]
            let u = CGPoint(x: prev.x - corner.x, y: prev.y - corner.y), v = CGPoint(x: next.x - corner.x, y: next.y - corner.y)
            return abs(u.x * v.x + u.y * v.y) / (length(.zero, u) * length(.zero, v)) <= limit
        }
    }
}

/// Finds the sheet of homework in a desk-camera photo and straightens it, so the page gets the upload's pixels
/// instead of the desk around it, upright even when the book lies at an angle. Never cuts into the page: when unsure
/// it keeps more desk, or the whole photo.
enum PaperCrop {
    enum Plan: Equatable {
        /// Warp this outline flat and upright.
        case straighten(PaperQuad)
        /// Cut out this upright box (normalized, origin bottom left) without warping.
        case box(CGRect)
    }

    /// Pages smaller than this share of the photo are more likely a sticker or a picture on the page; keep the whole photo.
    static let minArea: CGFloat = 0.08
    /// A page already this big gains little from cropping, and the detector may have found the desk itself.
    static let maxArea: CGFloat = 0.85
    /// How far (share of the photo) a rectangle corner may sit from the segmenter's to count as the same page.
    static let cornerAgreement: CGFloat = 0.05

    /// What to do with a photo `aspect` (width / height) wide, from what Vision found, or nil to keep the whole photo.
    ///
    /// Vision's document segmenter finds the page reliably, even an open book with curved pages, but its corners are
    /// coarse and now and then one is far off (a real photo had a corner 15% away, which would have cut off the
    /// bottom of a page). The rectangle detector has accurate corners but often locks onto something else (a desk
    /// edge, a picture on the page). So, from most to least sure:
    /// 1. both agree on all four corners → straighten the rectangle, small margin;
    /// 2. the segmenter's outline is paper-shaped → straighten it, wider margin;
    /// 3. it is not → cut the upright box around it, wide margin, no warping, so nothing is lost;
    /// 4. no page, or one too small or too big → keep the whole photo.
    static func plan(rectangle: PaperQuad?, document: PaperQuad?, aspect: CGFloat) -> Plan? {
        guard let document else { return nil }   // a rectangle alone is too often not the page
        guard (minArea...maxArea).contains(document.area) else { return nil }
        if let rectangle, zip(rectangle.corners, document.corners).allSatisfy({ hypot($0.x - $1.x, $0.y - $1.y) <= cornerAgreement }) {
            return .straighten(rectangle.grown(by: 0.03))
        }
        if document.isPaperShaped(aspect: aspect) {
            return .straighten(document.grown(by: 0.06))
        }
        return .box(document.grown(by: 0.08).bounds)
    }

    static func plan(for image: CGImage) -> Plan? {
        let rectangles = VNDetectRectanglesRequest()
        rectangles.minimumAspectRatio = 0.3
        rectangles.maximumAspectRatio = 1
        rectangles.minimumSize = 0.25
        rectangles.quadratureTolerance = 30
        rectangles.minimumConfidence = 0.6
        rectangles.maximumObservations = 1
        let document = VNDetectDocumentSegmentationRequest()
        let handler = VNImageRequestHandler(cgImage: image)
        try? handler.perform([rectangles])
        try? handler.perform([document])   // separately: unavailable on some simulators, which must not lose the rectangles
        return plan(rectangle: rectangles.results?.first.map(PaperQuad.init),
                    document: document.results?.first(where: { $0.confidence >= 0.6 }).map(PaperQuad.init),
                    aspect: CGFloat(image.width) / CGFloat(max(1, image.height)))
    }

    /// The page inside `quad`, warped flat and upright.
    static func straighten(_ image: CGImage, to quad: PaperQuad) -> CGImage? {
        let w = CGFloat(image.width), h = CGFloat(image.height)
        func pixel(_ p: CGPoint) -> CIVector { CIVector(x: p.x * w, y: p.y * h) }
        let flat = CIImage(cgImage: image).applyingFilter("CIPerspectiveCorrection", parameters: [
            "inputTopLeft": pixel(quad.topLeft), "inputTopRight": pixel(quad.topRight),
            "inputBottomRight": pixel(quad.bottomRight), "inputBottomLeft": pixel(quad.bottomLeft),
        ])
        // The filter's own output size can be far off the page's shape (a real photo came out twice as wide as it
        // should), so scale it to the page's measured size: its longer top/bottom edge by its longer side edge.
        func length(_ a: CGPoint, _ b: CGPoint) -> CGFloat { hypot((a.x - b.x) * w, (a.y - b.y) * h) }
        let width = max(length(quad.topLeft, quad.topRight), length(quad.bottomLeft, quad.bottomRight)).rounded()
        let height = max(length(quad.topLeft, quad.bottomLeft), length(quad.topRight, quad.bottomRight)).rounded()
        let extent = flat.extent
        guard width >= 1, height >= 1, extent.width >= 1, extent.height >= 1, extent.width.isFinite, extent.height.isFinite else { return nil }
        let page = flat.transformed(by: CGAffineTransform(translationX: -extent.minX, y: -extent.minY)
            .concatenating(CGAffineTransform(scaleX: width / extent.width, y: height / extent.height)))
        return CIContext(options: [.cacheIntermediates: false]).createCGImage(page, from: CGRect(x: 0, y: 0, width: width, height: height))
    }

    /// The upright box (normalized, origin bottom left) cut out of the image.
    static func cut(_ image: CGImage, to box: CGRect) -> CGImage? {
        let w = CGFloat(image.width), h = CGFloat(image.height)
        // CGImage rows run top-down.
        let pixels = CGRect(x: box.minX * w, y: (1 - box.maxY) * h, width: box.width * w, height: box.height * h)
            .integral.intersection(CGRect(x: 0, y: 0, width: w, height: h))
        guard !pixels.isNull, pixels.width >= 1, pixels.height >= 1 else { return nil }
        return image.cropping(to: pixels)
    }

    /// The page, straightened or cut out, or nil when no page was found (keep the whole photo then).
    static func paper(_ image: CGImage) -> CGImage? {
        switch plan(for: image) {
        case .straighten(let quad): straighten(image, to: quad)
        case .box(let box): cut(image, to: box)
        case nil: nil
        }
    }
}
