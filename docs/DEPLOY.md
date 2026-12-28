# Deploy to Cloudflare Pages

These steps have not been tested on real devices.

1. Push the repository to GitHub.
2. In Cloudflare, open **Workers & Pages**, choose **Create application**, then **Pages** and **Import an existing Git repository**.
3. Select the GitHub repository. Set the production branch to `main`, turn on preview deployments for the other branches, set the build command to `npm run build`, and the build output directory to `dist`.
4. Deploy. Cloudflare Pages runs the build and publishes the static files.
5. In the project, open **Custom domains**, add the intended `*.vibingfun.com` subdomain, then create or accept the DNS record Cloudflare requests. Wait until the domain shows as active.
6. Open the custom subdomain over HTTPS and complete the device checks below before announcing it.

`public/_headers` configures cache control, security headers and the accelerometer and gyroscope permissions policy for the published site.

## Device test checklist

Test on an iPhone and an Android tablet. These checks have not been tested on real devices.

- [ ] First tap starts the game and enables sound.
- [ ] iPhone silent switch behaviour is understood and acceptable.
- [ ] Portrait and landscape both lay out and play correctly.
- [ ] Tilt can be enabled, calibrated and disabled.
- [ ] Android buzz works when enabled.
- [ ] Play continuously for 20 minutes without a crash or stalled input.
- [ ] Check device heat and battery use during that session.
- [ ] Background the browser, return, and confirm the game is paused with no held input.
