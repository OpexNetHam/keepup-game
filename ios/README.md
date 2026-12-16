# Keep-up iPhone app (ARKit + LiDAR)

The native version of the game. It uses ARKit 3D body tracking with the back camera. LiDAR gives the skeleton its true size and finds the real floor, and a 3D football appears in your room. Mirror the phone to your TV with AirPlay to play.

Needs an iPhone with an A12 chip or newer. LiDAR (Pro models) makes tracking and floor detection better.

## Install on your iPhone (free Apple ID, no paid account)

1. Install **Xcode** from the Mac App Store and open it once so it finishes setting up (it asks to install the iOS platform: say yes).
2. Xcode → Settings → Accounts → **+** → Apple ID, and sign in.
3. Double-click `ios/KeepUp/KeepUp.xcodeproj`.
4. Click the **KeepUp** project in the left sidebar → **Signing & Capabilities** tab → Team: pick your name (Personal Team). If it says the bundle identifier is taken, change `com.opexnetham.keepup` to something unique.
5. Plug your iPhone into the Mac with a cable, unlock it, and tap **Trust**.
6. On the iPhone: Settings → Privacy & Security → **Developer Mode** → on (it restarts).
7. In Xcode, pick your iPhone at the top, and press **▶ Run**.
8. The first time, the iPhone says the developer isn't trusted: Settings → General → VPN & Device Management → your Apple ID → **Trust**. Then open Keep-up.

With a free account the app stops opening after 7 days. Plug in and press Run again to refresh it.

## Playing

1. Prop the phone up sideways, **back camera facing you**, about 2.5 to 3.5 m away.
2. Control Center → Screen Mirroring → your TV.
3. Open Keep-up and step back until your feet are in view. A 3-2-1 countdown starts, and the ball drops in front of you.
4. Kick it up with a lifted foot. When it hits the floor, the next round starts by itself.

Tuning values (gravity, kick strength, hitbox size) are at the top of `GameEngine.swift`.
