import Foundation
import AudioToolbox

/// All game rules and ball physics. Knows nothing about ARKit.
///
/// Coordinates are metres in a "camera-facing" frame:
///  - `u`: left/right across the camera's view (0 = straight ahead of the camera)
///  - `y`: height in the world (gravity pulls along -y)
///  - `d`: distance from the camera, along the floor
/// The ball moves in u and y; its depth follows the player, so you never have
/// to judge depth on a flat TV picture. LiDAR gives true metric scale and the floor.
enum Tuning {
    static let gravity: Float = 4.0          // m/s²; real gravity is 9.8, this floats more
    static let kickSpeed: Float = 3.2        // m/s upward after a kick → peaks ≈ 1.3 m higher
    static let kickBoostMax: Float = 1.0     // extra speed from a fast upward foot
    static let sideFromOffset: Float = 4.0   // sideways speed from hitting the ball off-centre
    static let sideMax: Float = 1.2
    static let ballRadius: Float = 0.11      // a real size-5 football
    static let footRadius: Float = 0.13      // generous foot hitbox
    static let depthTolerance: Float = 0.45  // how far in front/behind the ball a foot can be
    static let kickCooldown: Double = 0.3
    static let liftNeeded: Float = 0.08      // a foot must be lifted this much above standing…
    static let upSpeedNeeded: Float = 0.6    // …or moving up this fast, to count as a kick
    static let standWindow: Double = 1.5     // seconds of foot heights used to find standing height
    static let readyTime: Double = 0.8
    static let countdown: Double = 3
    static let overTime: Double = 3
}

/// One frame of tracking, already converted to the camera-facing frame.
struct BodyObservation {
    var feet: [SIMD3<Float>?]   // (u, y, d) of the left and right foot; nil if not tracked
    var bodyU: Float            // where the hips are, left/right
    var bodyD: Float            // how far the player stands from the camera
    var floorPlanes: [Float]    // heights of horizontal surfaces LiDAR found
    var halfWidthPerMetre: Float // half the camera's view width at 1 m distance
}

final class GameEngine: ObservableObject {
    enum Phase { case ready, countdown, play, over }

    // Published only when they change, so SwiftUI isn't redrawn every frame.
    @Published private(set) var phase: Phase = .ready
    @Published private(set) var score = 0
    @Published private(set) var best = UserDefaults.standard.integer(forKey: "keepup.best")
    @Published private(set) var countdownNumber = 3
    @Published private(set) var feetInView = false
    @Published private(set) var floorFromLiDAR = false

    struct Foot {
        var seen = false
        var u: Float = 0, y: Float = 0, d: Float = 0
        var pu: Float = 0, py: Float = 0
        var vu: Float = 0, vy: Float = 0
        var lastKick: Double = -10
    }
    private(set) var feet = [Foot(), Foot()]

    // Ball state (u, y) plus the depth it's drawn at.
    private(set) var ballU: Float = 0
    private(set) var ballY: Float = 1
    private(set) var ballD: Float = 2
    private var ballVU: Float = 0
    private var ballVY: Float = 0
    private(set) var spin: Float = 0           // radians/s, for drawing
    private(set) var floorY: Float = 0
    private(set) var lastKickTime: Double = -10

    private var halfWidth: Float = 1.2
    private var bodyU: Float = 0
    private var phaseTime: Double = 0
    private var readyFor: Double = 0
    private var standSamples: [(t: Double, y: Float)] = []
    private var standingFootY: Float = 0.07
    private var lastFootTime: Double = 0

    var ballVisible: Bool { phase != .ready }

    // MARK: Tracking input

    func observe(_ obs: BodyObservation?, time: Double) {
        guard let obs else {
            for i in feet.indices { feet[i].seen = false }
            setIfChanged(\.feetInView, false)
            return
        }
        let dt = Float(max(time - lastFootTime, 1.0 / 120))
        lastFootTime = time

        for i in 0..<2 {
            guard let p = obs.feet[i] else { feet[i].seen = false; continue }
            var f = feet[i]
            if !f.seen { f.u = p.x; f.y = p.y; f.vu = 0; f.vy = 0 }
            f.pu = f.u; f.py = f.y
            f.vu = (p.x - f.u) / dt
            f.vy = (p.y - f.y) / dt
            f.u = p.x; f.y = p.y; f.d = p.z
            f.seen = true
            feet[i] = f
        }
        let bothFeet = feet[0].seen && feet[1].seen
        setIfChanged(\.feetInView, bothFeet)
        bodyU = obs.bodyU
        // Ease the ball's depth toward the player's so it stays at their feet.
        ballD += (obs.bodyD - ballD) * 0.2
        halfWidth = max(0.5, obs.bodyD * obs.halfWidthPerMetre - Tuning.ballRadius)

        // Standing height of a foot = lowest either foot reached recently.
        let lowest = feet.filter(\.seen).map(\.y).min()
        if let lowest { standSamples.append((time, lowest)) }
        standSamples.removeAll { time - $0.t > Tuning.standWindow }
        if let s = standSamples.map(\.y).min() { standingFootY = s }

        // Floor: a LiDAR plane just below the standing foot, else estimate from the feet.
        let plane = obs.floorPlanes
            .filter { $0 <= standingFootY + 0.02 && $0 >= standingFootY - 0.35 }
            .max()
        floorY = plane ?? (standingFootY - 0.07)
        setIfChanged(\.floorFromLiDAR, plane != nil)

        // Check the path each foot swept since the last frame, so fast kicks aren't missed.
        for i in 0..<2 { tryKick(i, time: time, swept: true) }
    }

    // MARK: Game loop

    func step(dt: Double, time: Double) {
        phaseTime += dt
        switch phase {
        case .ready:
            readyFor = feetInView ? readyFor + dt : 0
            if readyFor >= Tuning.readyTime {
                setIfChanged(\.score, 0)
                setPhase(.countdown)
            }
        case .countdown:
            placeBallAbovePlayer()
            setIfChanged(\.countdownNumber, max(1, Int(ceil(Tuning.countdown - phaseTime))))
            if phaseTime >= Tuning.countdown { setPhase(.play) }
        case .play:
            let fdt = Float(dt)
            ballVY -= Tuning.gravity * fdt
            ballU += ballVU * fdt
            ballY += ballVY * fdt
            spin *= powf(0.6, fdt)
            if ballU < -halfWidth { ballU = -halfWidth; ballVU = abs(ballVU) * 0.8 }
            if ballU > halfWidth { ballU = halfWidth; ballVU = -abs(ballVU) * 0.8 }
            for i in 0..<2 { tryKick(i, time: time, swept: false) }
            if ballVY < 0 && ballY - Tuning.ballRadius <= floorY {
                ballY = floorY + Tuning.ballRadius
                if score > best {
                    best = score
                    UserDefaults.standard.set(best, forKey: "keepup.best")
                }
                AudioServicesPlaySystemSound(1053)
                setPhase(.over)
            }
        case .over:
            if phaseTime >= Tuning.overTime {
                readyFor = 0
                setPhase(.ready)
            }
        }
    }

    // MARK: Rules

    private func placeBallAbovePlayer() {
        ballU = min(max(bodyU, -halfWidth), halfWidth)
        ballY = floorY + 1.4
        ballVU = 0; ballVY = 0; spin = 0
    }

    private func tryKick(_ i: Int, time: Double, swept: Bool) {
        guard phase == .play else { return }
        let f = feet[i]
        guard f.seen, time - f.lastKick >= Tuning.kickCooldown else { return }
        guard ballVY < 1.0 else { return }                              // already flying up
        guard abs(f.d - ballD) < Tuning.depthTolerance else { return }  // foot in front/behind the ball
        // A foot standing on the floor doesn't count: it must be lifted or moving up.
        guard f.y - standingFootY >= Tuning.liftNeeded || f.vy >= Tuning.upSpeedNeeded else { return }

        let (dist, cu, cy) = swept
            ? segmentDistance(ballU, ballY, f.pu, f.py, f.u, f.y)
            : (hypotf(ballU - f.u, ballY - f.y), f.u, f.y)
        guard dist <= Tuning.ballRadius + Tuning.footRadius else { return }
        guard ballY >= cy - Tuning.footRadius * 0.6 else { return }     // ball must be above the foot

        feet[i].lastKick = time
        lastKickTime = time
        let boost = min(max(f.vy * 0.25, 0), Tuning.kickBoostMax)
        ballVY = Tuning.kickSpeed + boost
        let side = (ballU - cu) * Tuning.sideFromOffset + f.vu * 0.2
        ballVU = min(max(side, -Tuning.sideMax), Tuning.sideMax)
        spin = -ballVU * 8
        ballY = max(ballY, cy + (Tuning.ballRadius + Tuning.footRadius) * 0.9)
        score += 1
        AudioServicesPlaySystemSound(1104)
    }

    private func segmentDistance(_ px: Float, _ py: Float, _ ax: Float, _ ay: Float,
                                 _ bx: Float, _ by: Float) -> (Float, Float, Float) {
        let dx = bx - ax, dy = by - ay
        let len2 = dx * dx + dy * dy
        let k = len2 > 0 ? min(max(((px - ax) * dx + (py - ay) * dy) / len2, 0), 1) : 0
        let cx = ax + dx * k, cy = ay + dy * k
        return (hypotf(px - cx, py - cy), cx, cy)
    }

    private func setPhase(_ p: Phase) { phase = p; phaseTime = 0 }

    private func setIfChanged<T: Equatable>(_ key: ReferenceWritableKeyPath<GameEngine, T>, _ value: T) {
        if self[keyPath: key] != value { self[keyPath: key] = value }
    }
}
