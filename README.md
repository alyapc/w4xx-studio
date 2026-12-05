# w4xx Cloud Audio & Discord Bot Portal (v5.0)

Web portal for managing **official Discord Bot tokens** (`Bot` authorization), docking bots into voice channels, uploading audio tracks, and streaming real-time FFmpeg DSP-processed audio.

## Highlights
- **w4xx Animated Studio UI**: Cyber-glass theme with ambient YouTube background video (`PfDu-rg4u6A`), dual **Green (`AUDIO ON`) / Red (`MUTE BG`)** background audio controls, particle aura canvas, and responsive desktop + mobile layout.
- **Audio Vault & Live Soundboard**: Upload MP3, WAV, M4A, OGG, FLAC, AAC, or OPUS tracks and preview locally or stream into Discord VC.
- **Unrestricted Real-Time DSP Audio FX Rack**:
  - **Stream Master Volume Gain**: High-range slider + custom `%` input (unlimited custom % gain routed through dynamic compressor & soft lookahead limiter `alimiter` so audio scales clearly without harsh square-wave clipping).
  - **Low-End Bass Boost EQ** (`0 dB` to `+30 dB`).
  - **Echo FX** (`0%–100%` stereo `aecho` delay/decay with ON/OFF toggle).
  - **Loudness / Punch Maximizer** (`0%–100%` `acompressor` + `dynaudnorm` with ON/OFF toggle).
  - **Noise Suppression** (`0%–100%` `highpass` + `lowpass` + `afftdn` denoiser with ON/OFF toggle).
- **Official Discord Bot Enforcement & OAuth2 Invite Generator**: Accepts official Discord Bot tokens only (user account tokens are blocked) and generates OAuth2 bot invite URLs (`discord.com/oauth2/authorize`) for adding bots to servers.

## Deploy to Render (Docker)
1. Push this `w4xx-portal` folder to a GitHub repository.
2. In [Render](https://dashboard.render.com/), connect that repository using `render.yaml` (Docker runtime, health check `/api/health`).
3. Optional security: set `PANEL_PASSWORD` env var on Render (`X-Panel-Key` header).
