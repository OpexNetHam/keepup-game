import ARKit
import Combine
import RealityKit
import SwiftUI
import UIKit

struct GameView: View {
    @StateObject private var engine = GameEngine()

    var body: some View {
        ZStack {
            if ARBodyTrackingConfiguration.isSupported {
                ARGameContainer(engine: engine).ignoresSafeArea()
                HUD(engine: engine)
            } else {
                Text("This iPhone doesn't support 3D body tracking.")
                    .font(.title2).foregroundStyle(.white)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .background(Color.black)
            }
        }
    }
}

// MARK: - Text on top of the camera picture

private struct HUD: View {
    @ObservedObject var engine: GameEngine

    var body: some View {
        GeometryReader { geo in
            let h = geo.size.height
            ZStack {
                VStack {
                    HStack {
                        Spacer()
                        Text("Best \(engine.best)")
                            .font(.system(size: h * 0.045, weight: .semibold))
                            .padding(.trailing, h * 0.05)
                    }
                    .overlay {
                        if engine.phase == .play || engine.phase == .over {
                            Text("\(engine.score)")
                                .font(.system(size: h * 0.16, weight: .heavy, design: .rounded))
                                .contentTransition(.numericText())
                        }
                    }
                    .padding(.top, h * 0.04)
                    Spacer()
                }

                switch engine.phase {
                case .ready:
                    Text(engine.feetInView ? "Hold still…" : "Step back so your feet are in view")
                        .font(.system(size: h * 0.075, weight: .heavy))
                        .multilineTextAlignment(.center)
                case .countdown:
                    Text("\(engine.countdownNumber)")
                        .font(.system(size: h * 0.3, weight: .heavy, design: .rounded))
                case .play:
                    EmptyView()
                case .over:
                    VStack(spacing: h * 0.02) {
                        Text("Ball dropped!").font(.system(size: h * 0.1, weight: .heavy))
                        Text(engine.score >= engine.best && engine.score > 0 ? "New best!" : "Best \(engine.best)")
                            .font(.system(size: h * 0.055, weight: .semibold))
                    }
                }

                VStack {
                    Spacer()
                    HStack {
                        Text(engine.floorFromLiDAR ? "Floor: LiDAR" : "Floor: estimated")
                            .font(.system(size: h * 0.028, weight: .medium))
                            .opacity(0.6)
                        Spacer()
                    }
                    .padding([.leading, .bottom], h * 0.04)
                }
            }
            .foregroundStyle(.white)
            .shadow(color: .black.opacity(0.7), radius: 6)
            .frame(width: geo.size.width, height: geo.size.height)
        }
        .allowsHitTesting(false)
    }
}

// MARK: - AR view: camera, body tracking and the 3D ball

private struct ARGameContainer: UIViewRepresentable {
    let engine: GameEngine

    func makeCoordinator() -> ARGameCoordinator { ARGameCoordinator(engine: engine) }

    func makeUIView(context: Context) -> ARView {
        let view = ARView(frame: .zero, cameraMode: .ar, automaticallyConfigureSession: false)
        context.coordinator.start(in: view)
        return view
    }

    func updateUIView(_ uiView: ARView, context: Context) {}

    static func dismantleUIView(_ uiView: ARView, coordinator: ARGameCoordinator) {
        uiView.session.pause()
    }
}

final class ARGameCoordinator: NSObject {
    private let engine: GameEngine
    private weak var view: ARView?
    private var updateSubscription: Cancellable?
    private var clock: Double = 0

    private let worldAnchor = AnchorEntity(world: .zero)
    private var ball = ModelEntity()
    private var shadow = ModelEntity()
    private var footMarkers: [ModelEntity] = []
    private var ballRotation = simd_quatf(angle: 0, axis: [0, 0, 1])

    // Skeleton joints we use.
    private let joints: [String: Int] = {
        let def = ARSkeletonDefinition.defaultBody3D
        var map: [String: Int] = [:]
        for name in ["hips_joint", "left_foot_joint", "left_toes_joint", "right_foot_joint", "right_toes_joint"] {
            let i = def.index(for: ARSkeleton.JointName(rawValue: name))
            if i != NSNotFound { map[name] = i }
        }
        return map
    }()

    init(engine: GameEngine) { self.engine = engine }

    func start(in view: ARView) {
        self.view = view
        view.renderOptions.insert(.disableMotionBlur)
        view.environment.lighting.intensityExponent = 1

        let config = ARBodyTrackingConfiguration()
        config.automaticSkeletonScaleEstimationEnabled = true // uses LiDAR for true body size
        config.planeDetection = [.horizontal]                  // LiDAR finds the floor fast
        view.session.run(config)

        buildScene(in: view)
        updateSubscription = view.scene.subscribe(to: SceneEvents.Update.self) { [weak self] event in
            self?.update(dt: event.deltaTime)
        }
    }

    private func buildScene(in view: ARView) {
        let r = Tuning.ballRadius
        var ballMaterial = SimpleMaterial(color: .white, roughness: 0.35, isMetallic: false)
        if let cg = Self.footballTexture(),
           let tex = try? TextureResource.generate(from: cg, options: .init(semantic: .color)) {
            ballMaterial.color = .init(tint: .white, texture: .init(tex))
        }
        ball = ModelEntity(mesh: .generateSphere(radius: r), materials: [ballMaterial])
        shadow = ModelEntity(mesh: .generatePlane(width: r * 2.2, depth: r * 2.2, cornerRadius: r * 1.1),
                             materials: [UnlitMaterial(color: UIColor.black.withAlphaComponent(0.35))])
        for _ in 0..<2 {
            let m = ModelEntity(mesh: .generateSphere(radius: Tuning.footRadius * 0.6),
                                materials: [UnlitMaterial(color: UIColor.systemGreen.withAlphaComponent(0.55))])
            footMarkers.append(m)
            worldAnchor.addChild(m)
        }
        worldAnchor.addChild(ball)
        worldAnchor.addChild(shadow)
        view.scene.addAnchor(worldAnchor)
    }

    // MARK: Per-frame

    private func update(dt: Double) {
        guard let view, let frame = view.session.currentFrame else { return }
        clock += dt
        let cam = frame.camera
        let camPos = SIMD3<Float>(cam.transform.columns.3.x, cam.transform.columns.3.y, cam.transform.columns.3.z)
        // Camera's right and forward directions, flattened onto the floor.
        let right = normalizeFlat(SIMD3(cam.transform.columns.0.x, 0, cam.transform.columns.0.z))
        let forward = normalizeFlat(SIMD3(-cam.transform.columns.2.x, 0, -cam.transform.columns.2.z))
        let toLocal = { (p: SIMD3<Float>) -> SIMD3<Float> in
            let rel = p - camPos
            return SIMD3(simd_dot(rel, right), p.y, simd_dot(rel, forward))
        }
        let toWorld = { (u: Float, y: Float, d: Float) -> SIMD3<Float> in
            var p = camPos + right * u + forward * d
            p.y = y
            return p
        }

        // Body tracking → feet.
        let body = frame.anchors.compactMap { $0 as? ARBodyAnchor }.first { $0.isTracked }
        var observation: BodyObservation?
        if let body {
            let skeleton = body.skeleton
            func jointWorld(_ name: String) -> SIMD3<Float>? {
                guard let i = joints[name], skeleton.isJointTracked(i) else { return nil }
                let m = body.transform * skeleton.jointModelTransforms[i]
                return SIMD3(m.columns.3.x, m.columns.3.y, m.columns.3.z)
            }
            func foot(_ side: String) -> SIMD3<Float>? {
                let ankle = jointWorld("\(side)_foot_joint")
                let toes = jointWorld("\(side)_toes_joint")
                switch (ankle, toes) {
                case let (a?, t?): return toLocal(a * 0.4 + t * 0.6) // centre of the foot, toward the toes
                case let (a?, nil): return toLocal(a)
                case let (nil, t?): return toLocal(t)
                default: return nil
                }
            }
            let hips = toLocal(jointWorld("hips_joint") ?? SIMD3(body.transform.columns.3.x,
                                                                   body.transform.columns.3.y,
                                                                   body.transform.columns.3.z))
            let planes = frame.anchors.compactMap { $0 as? ARPlaneAnchor }
                .filter { $0.alignment == .horizontal }
                .map { $0.transform.columns.3.y }
            let intr = cam.intrinsics
            let halfWidthPerMetre = Float(cam.imageResolution.width) / 2 / intr[0][0]
            observation = BodyObservation(feet: [foot("left"), foot("right")],
                                          bodyU: hips.x, bodyD: hips.z,
                                          floorPlanes: planes,
                                          halfWidthPerMetre: halfWidthPerMetre)
        }
        engine.observe(observation, time: clock)

        // Physics in small fixed steps.
        let steps = max(1, Int(ceil(dt / (1.0 / 120))))
        for _ in 0..<steps { engine.step(dt: dt / Double(steps), time: clock) }

        // Move the 3D objects.
        ball.isEnabled = engine.ballVisible
        shadow.isEnabled = engine.ballVisible
        ball.position = toWorld(engine.ballU, engine.ballY, engine.ballD)
        ballRotation = simd_quatf(angle: engine.spin * Float(dt), axis: forward) * ballRotation
        ball.orientation = ballRotation
        let height = max(0, engine.ballY - engine.floorY)
        let shadowScale = max(0.3, 1 - height * 0.4)
        shadow.position = toWorld(engine.ballU, engine.floorY + 0.005, engine.ballD)
        shadow.scale = SIMD3(repeating: shadowScale)

        for (i, marker) in footMarkers.enumerated() {
            let f = engine.feet[i]
            marker.isEnabled = f.seen
            marker.position = toWorld(f.u, f.y, f.d)
            let hot = clock - f.lastKick < 0.2
            marker.scale = SIMD3(repeating: hot ? 1.5 : 1)
        }
    }

    private func normalizeFlat(_ v: SIMD3<Float>) -> SIMD3<Float> {
        let l = simd_length(v)
        return l > 1e-4 ? v / l : SIMD3(1, 0, 0)
    }

    // A simple black-and-white football pattern, drawn once.
    private static func footballTexture() -> CGImage? {
        let size = CGSize(width: 512, height: 256)
        let image = UIGraphicsImageRenderer(size: size).image { ctx in
            UIColor.white.setFill()
            ctx.fill(CGRect(origin: .zero, size: size))
            UIColor(white: 0.1, alpha: 1).setFill()
            for row in 0..<3 {
                for col in 0..<6 {
                    let x = CGFloat(col) * 85 + (row % 2 == 0 ? 0 : 42)
                    let y = CGFloat(row) * 90 + 30
                    let path = UIBezierPath()
                    for k in 0..<5 {
                        let a = -CGFloat.pi / 2 + CGFloat(k) * 2 * .pi / 5
                        let p = CGPoint(x: x + cos(a) * 26, y: y + sin(a) * 26)
                        k == 0 ? path.move(to: p) : path.addLine(to: p)
                    }
                    path.close()
                    path.fill()
                }
            }
        }
        return image.cgImage
    }
}
