battleway/
├── game/                   # Pillar 1: Pure Three.js 3D engine (No Solana, no React)
│   └── src/
│       ├── index.ts        # Exports GameEngine + typed event callbacks
│       └── ...
│
├── contracts/              # Pillar 2: Anchor Rust smart contracts + MagicBlock ER/VRF
│   ├── Anchor.toml
│   ├── Cargo.toml
│   ├── programs/
│   │   └── battleway/      # lib.rs, state/, instructions/
│   └── tests/              # anchor test (standalone Devnet/ER tests)
│
└── web/                    # Pillar 3: Next.js app (The "Bridge" that merges both later)
    └── src/
        ├── app/            # Lobby & Arena pages
        ├── components/     # Mounts <GameViewport /> + HUD overlays
        └── solana/         # MagicRouter, Session Keys, Pyth stream, Anchor IDL client