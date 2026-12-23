/**
 * Styles of the panel. They live in one string because the panel is loaded
 * into the Signal K admin page as a single script. Every class starts with
 * `ewp-`, and controls set all they need, so the admin page's own styles
 * neither leak in nor out.
 */
export const STYLES = `
.ewp{--ewp-page:#f4f7fb;--ewp-surface:#fff;--ewp-text:#1b2733;--ewp-muted:#51606f;--ewp-line:#d5dee8;
--ewp-accent:#0b4fae;--ewp-accent-soft:#e3edfa;--ewp-ok:#1a7f4b;--ewp-off:#a8430a;--ewp-focus:#2f7be8;
position:relative;display:flex;flex-direction:column;overflow:hidden;background:var(--ewp-page);
color:var(--ewp-text);font-size:16px;line-height:1.4}
.ewp *,.ewp *::before{box-sizing:border-box}
.ewp-full{position:fixed;top:0;right:0;bottom:0;left:0;z-index:2000;height:auto!important}
.ewp-icon{width:22px;height:22px;flex:none;fill:none;stroke:currentColor;stroke-width:2;
stroke-linecap:round;stroke-linejoin:round}
.ewp-icon-more{stroke-width:4}

.ewp-button,.ewp-tab,.ewp-item{font:inherit;color:inherit;background:none;border:0;margin:0;cursor:pointer;
text-decoration:none;display:flex;align-items:center;gap:8px;min-height:44px;min-width:44px;
border-radius:8px;white-space:nowrap}
.ewp-button{justify-content:center;padding:0 12px;font-weight:600}
.ewp-button:hover,.ewp-tab:hover,.ewp-item:hover{background:var(--ewp-accent-soft);color:inherit;text-decoration:none}
.ewp-primary,.ewp-primary:hover{background:var(--ewp-accent);color:#fff;padding:0 20px}
.ewp a:focus-visible,.ewp button:focus-visible{outline:3px solid var(--ewp-focus);outline-offset:-3px}
.ewp .ewp-primary:focus-visible{outline-offset:2px}
.ewp .ewp-handle:focus-visible{outline-color:#fff}

.ewp-bar{flex:none;display:flex;align-items:center;gap:4px;height:52px;padding:0 8px;position:relative;z-index:2;
background:var(--ewp-surface);border-bottom:1px solid var(--ewp-line)}
.ewp-tabs{flex:1;min-width:0;scroll-padding:0 36px;display:flex;gap:4px;overflow-x:auto;scrollbar-width:none;
margin:0 4px;padding:0 20px 0 4px;border-left:1px solid var(--ewp-line);
-webkit-mask-image:linear-gradient(to left,transparent,#000 28px);mask-image:linear-gradient(to left,transparent,#000 28px)}
.ewp-tabs::-webkit-scrollbar{display:none}
.ewp-tab{flex:none;padding:0 12px 0 8px;color:var(--ewp-muted)}
.ewp-tab[aria-current]{background:var(--ewp-accent-soft);color:var(--ewp-accent);font-weight:600}
.ewp-badge{flex:none;display:grid;place-items:center;width:26px;height:26px;border-radius:7px;color:#fff;
font-size:14px;font-weight:700;line-height:1}

.ewp-menu-anchor{position:relative}
.ewp-menu{position:absolute;top:100%;right:0;margin-top:4px;min-width:240px;padding:6px;background:var(--ewp-surface);
border:1px solid var(--ewp-line);border-radius:12px;box-shadow:0 8px 28px rgba(16,32,52,.22)}
.ewp-item{width:100%;padding:0 12px;text-align:left}
.ewp-item .ewp-icon{margin-left:auto}

.ewp-stage{flex:1;position:relative;min-height:0}
.ewp-frame{position:absolute;top:0;right:0;bottom:0;left:0}
.ewp-frame[hidden]{display:none}
.ewp-frame iframe{color-scheme:normal;position:relative;display:block;width:100%;height:100%;border:0}
.ewp-frame .ewp-loaded{background:#fff}
.ewp-opening{position:absolute;top:0;right:0;bottom:0;left:0;display:flex;flex-direction:column;align-items:center;
justify-content:center;gap:16px;background:var(--ewp-page);color:var(--ewp-muted)}
.ewp-spinner{width:32px;height:32px;border:3px solid var(--ewp-line);border-top-color:var(--ewp-accent);
border-radius:50%;animation:ewp-spin 1s linear infinite}
@keyframes ewp-spin{to{transform:rotate(360deg)}}

.ewp-full.ewp-in-app .ewp-bar{position:absolute;top:0;right:0;left:0;box-shadow:0 4px 20px rgba(16,32,52,.25)}
.ewp-handle{position:absolute;top:0;left:50%;z-index:2;width:88px;height:32px;margin-left:-44px;padding:0;border:0;
display:grid;place-items:center;border-radius:0 0 14px 14px;background:rgba(20,34,50,.55);color:#fff;cursor:pointer}
.ewp-handle:hover{background:rgba(20,34,50,.85)}

.ewp-home{flex:1;overflow:auto;padding:24px}
.ewp-home-head{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin:0 0 16px}
.ewp-title{flex:1;margin:0;font-size:24px;font-weight:700;line-height:1.3;color:inherit}
.ewp>.ewp-message{margin:24px 24px 0}
.ewp-in-app>.ewp-message{flex:none;margin:0;border-radius:0}
.ewp>.ewp-login{flex:none;display:flex;flex-wrap:wrap;align-items:center;gap:8px 16px;margin:0;border-radius:0}
.ewp-full.ewp-in-app>.ewp-bar~.ewp-login{margin-top:52px}
.ewp [tabindex="-1"]:focus{outline:none}
.ewp-tiles{list-style:none;margin:0;padding:0;display:grid;gap:12px;
grid-template-columns:repeat(auto-fill,minmax(min(100%,250px),1fr))}
.ewp-tile{display:flex;align-items:center;gap:14px;min-height:88px;padding:16px;border-radius:14px;
background:var(--ewp-surface);border:1px solid var(--ewp-line);color:inherit;text-decoration:none}
.ewp-tile:hover{border-color:var(--ewp-accent);color:inherit;text-decoration:none}
.ewp-tile .ewp-badge{width:52px;height:52px;border-radius:13px;font-size:26px}
.ewp-tile-text{min-width:0}
.ewp-tile-name{display:block;font-size:18px;font-weight:600;overflow-wrap:anywhere}
.ewp-tile-status{display:flex;align-items:center;gap:7px;font-size:14px;color:var(--ewp-muted)}
.ewp-tile-status::before{content:"";flex:none;width:9px;height:9px;border-radius:50%;border:2px solid currentColor}
.ewp-online::before{background:var(--ewp-ok);border-color:var(--ewp-ok)}
.ewp-offline{color:var(--ewp-off)}

.ewp-note{margin:auto;max-width:460px;padding:24px;text-align:center}
.ewp-note h2{margin:0 0 8px;font-size:22px;font-weight:700;line-height:1.3;color:inherit}
.ewp-note p{margin:0 0 20px;color:var(--ewp-muted)}
.ewp-note .ewp-button{display:inline-flex;vertical-align:middle}

.ewp-badge img[hidden]{display:none}
.ewp-badge img{width:100%;height:100%;object-fit:contain;border-radius:inherit}

.ewp-setup{flex:1;overflow:auto;padding:24px}
.ewp-setup-inner{max-width:720px;margin:0 auto}
.ewp-setup h2{margin:28px 0 8px;font-size:18px;font-weight:700;color:inherit}
.ewp-setup p{margin:0 0 12px;color:var(--ewp-muted)}
.ewp-rows{list-style:none;margin:0 0 16px;padding:0;background:var(--ewp-surface);border:1px solid var(--ewp-line);border-radius:14px}
.ewp-row{display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding:10px 12px}
.ewp-row+.ewp-row{border-top:1px solid var(--ewp-line)}
.ewp-row .ewp-badge{width:40px;height:40px;border-radius:10px;font-size:20px;margin-right:6px}
.ewp-row-text{flex:1;min-width:140px}
.ewp-row-name{display:block;font-weight:600;overflow-wrap:anywhere}
.ewp-row-obstacle{display:block;font-size:14px;color:var(--ewp-off)}
.ewp-row-address{display:block;font-size:14px;color:var(--ewp-muted);overflow-wrap:anywhere}
.ewp-button:disabled,.ewp-button[aria-disabled]{opacity:.4;cursor:default;background:none}
.ewp-primary:disabled,.ewp-primary[aria-disabled]{opacity:.6;background:var(--ewp-accent)}
.ewp-outline{border:1px solid var(--ewp-line);background:var(--ewp-surface)}
.ewp-field{display:block;margin:0 0 18px}
.ewp-label{display:block;margin-bottom:4px;font-weight:600}
.ewp-hint{display:block;margin-top:4px;font-size:14px;color:var(--ewp-muted)}
.ewp-input{display:block;width:100%;min-height:44px;padding:8px 12px;font:inherit;color:inherit;
background:var(--ewp-surface);border:1px solid #8795a4;border-radius:8px}
.ewp-input:focus-visible{outline:3px solid var(--ewp-focus);outline-offset:-1px}
.ewp-check{display:flex;gap:12px;align-items:flex-start;margin:0 0 18px;cursor:pointer}
.ewp-check input{flex:none;width:24px;height:24px;margin:0}
.ewp-actions{display:flex;flex-wrap:wrap;gap:8px;margin:0 0 16px}
.ewp-setup summary{min-height:44px;padding:10px 0;font-weight:600;cursor:pointer}
.ewp-message{margin:0 0 16px;padding:14px 16px;border-radius:12px;background:var(--ewp-accent-soft)}
.ewp-message.ewp-problem{background:#fdf0e8;color:#6e2c06}
.ewp-message p{margin:0 0 6px;color:inherit}
.ewp-message ul{margin:0;padding-left:20px}
.ewp-message p+.ewp-button{margin-top:12px;background:var(--ewp-surface);border:1px solid var(--ewp-line)}
.ewp-message p+.ewp-button:hover{border-color:var(--ewp-accent)}
.ewp-undo{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 6px 6px 16px}

.ewp-button[aria-pressed=true]{background:var(--ewp-accent-soft);color:var(--ewp-accent)}
.ewp-divider{position:absolute;top:0;bottom:0;width:16px;margin-left:-8px;z-index:1;cursor:col-resize;touch-action:none}
.ewp-divider::before{content:"";position:absolute;top:0;bottom:0;left:5px;width:6px;background:var(--ewp-line)}
.ewp-divider::after{content:"";position:absolute;top:50%;left:5px;width:6px;height:44px;margin-top:-22px;
border-radius:3px;background:var(--ewp-muted)}
.ewp-divider[aria-orientation=horizontal]{right:0;bottom:auto;left:0;width:auto;height:16px;margin:-8px 0 0;cursor:row-resize}
.ewp-divider[aria-orientation=horizontal]::before{top:5px;right:0;bottom:auto;left:0;width:auto;height:6px}
.ewp-divider[aria-orientation=horizontal]::after{top:5px;left:50%;width:44px;height:6px;margin:0 0 0 -22px}
.ewp-divider:focus-visible{outline:3px solid var(--ewp-focus);outline-offset:-3px}
.ewp-dragging iframe{pointer-events:none}
.ewp-choose{overflow:auto;padding:24px;background:var(--ewp-page)}
.ewp-choose h2{margin:0 0 12px;font-size:18px;font-weight:700;color:inherit}
.ewp-choose .ewp-rows{overflow:hidden}
.ewp-choose .ewp-item{min-height:56px;border-radius:0}
.ewp-choose li+li{border-top:1px solid var(--ewp-line)}

.ewp-night{--ewp-page:#0d1319;--ewp-surface:#161e27;--ewp-text:#c3ced9;--ewp-muted:#8b9aa9;--ewp-line:#2b3743;
--ewp-accent:#7fb2ff;--ewp-accent-soft:#1d2d42;--ewp-ok:#4fae7d;--ewp-off:#e0895a;--ewp-focus:#5b9dff;color-scheme:dark}
.ewp-night .ewp-primary,.ewp-night .ewp-primary:hover{color:#0b1a2b}
.ewp-night .ewp-badge{filter:brightness(.8)}
.ewp-night .ewp-message.ewp-problem{background:#33211a;color:#f0b995}

@media (max-width:1000px){.ewp-wide{display:none}}
@media (max-width:600px){.ewp-home,.ewp-setup{padding:16px}}
@media (prefers-reduced-motion:reduce){.ewp-spinner{animation-duration:4s}}
`
