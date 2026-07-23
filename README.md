# Generative UI

![A webcam portrait transformed into an oil painting by Generative UI](public/oil-paint.png)

Generative UI is an experimental Electron browser that restyles webpages in real time with generative AI. It captures the visible page, sends frames to fal.ai's realtime image model, and paints the transformed result back into the browser while preserving navigation and interaction.

## Requirements

- Node.js 24 (see `.node-version`)
- A [fal.ai](https://fal.ai/) API key

## Run locally

```sh
npm install
FAL_API=your_key_here npm start
```

The API key is read by Electron's main process and is not committed to the repository. You can also save a key from the app's settings; Electron encrypts it with the operating system's secure storage when available.

## Commands

```sh
npm run build  # bundle the Electron renderer
npm test       # run the JavaScript test suite
npm start      # build and launch the app
```

![The Generative UI browser restyling a webpage with a felt texture and an interactive laser](public/laser.png)

## Privacy and cost

When the generative filter is active, screenshots of the page you are viewing—or frames from your webcam when you explicitly select webcam mode—are sent to fal.ai for processing. Your fal.ai account is billed for that usage. Pause rendering when you do not need it.

## Status

This is experimental software intended for local development. It is not currently packaged, signed, or notarized for distribution.

## License

No license has been granted yet. All rights are reserved.
