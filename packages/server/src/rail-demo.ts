/** Shared by the bundled demo and the standalone first-test server. */
export function railDemo(mode?: string | null, standalone = false) {
  const scenario =
    mode === "sold-out" || mode === "missing" || mode === "slow" ? mode : "available";
  return `<!doctype html>
<html lang="en" data-scenario="${scenario}">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Alpine Rail</title>
    <link rel="icon" href="data:," />
    <style>
      * {
        box-sizing: border-box;
      }
      body {
        margin: 0;
        display: grid;
        min-height: 100vh;
        place-items: center;
        background: #f4efe5;
        color: #112f3d;
        font:
          26px system-ui,
          sans-serif;
      }
      main {
        width: min(92%, 1030px);
        background: white;
        border-radius: 26px;
        overflow: hidden;
        box-shadow: 0 12px 32px #49371514;
      }
      header {
        position: relative;
        background: #ffc677;
      }
      svg {
        display: block;
        width: 100%;
      }
      strong {
        position: absolute;
        inset: 9% auto auto 5%;
        font-weight: 850;
        letter-spacing: -0.04em;
        font-size: 1.3em;
      }
      section {
        padding: 4% 5% 5%;
      }
      h1 {
        font-size: clamp(27px, 5vw, 62px);
        line-height: 1.1;
        letter-spacing: -0.045em;
        margin: 0;
      }
      p {
        margin: 14px 0 36px;
        color: #485c63;
      }
      footer {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 14px;
        flex-wrap: wrap;
      }
      button,
      h2 {
        font: inherit;
        font-weight: 650;
        padding: 18px 30px;
        border-radius: 14px;
        border: 0;
      }
      button {
        cursor: pointer;
        background: #133948;
        color: white;
      }
      button:hover {
        background: #21546a;
      }
      h2 {
        margin: 0;
        background: #dcf5e7;
        color: #125840;
      }
      h2.error {
        background: #ffebe1;
        color: #9c3117;
      }
      @media (max-width: 740px) {
        body {
          font-size: 18px;
        }
        section {
          padding: 7%;
        }
        button,
        h2 {
          width: 100%;
          text-align: center;
        }
      }
    </style>
  </head>
  <body>
    <main>
      <header>
        <strong>Alpine Rail</strong>
        <svg viewBox="0 0 1030 313" aria-hidden="true">
          <circle cx="716" cy="129" r="95" fill="#fff2b2" />
          <path
            fill="#f18b58"
            d="M0 163 125 108 291 207 426 84 555 196 626 133 698 198 875 61 1030 149V313H0Z"
          />
          <path
            fill="#a04f53"
            d="M0 117 155 210 252 156 391 235 600 100 737 215 949 90 1030 142V313H0Z"
          />
          <path fill="#fff0c9" d="M529 146 600 100 669 158 610 133 591 149 579 132Z" />
          <path fill="#395767" d="M0 222 184 171 425 269 693 203 773 236 1030 109V313H0Z" />
          <path fill="#133948" d="M0 193Q137 229 317 302L745 279 1030 164V313H0Z" />
          <path stroke="#102935" stroke-width="16" d="M0 264H1030" />
          <path fill="#fdf2d9" d="M0 209H741Q781 209 823 242Q839 256 811 256H0Z" />
          <path stroke="#ed4828" stroke-width="10" d="M0 213H741Q768 213 792 226M0 249H821" />
          <path stroke="#143440" stroke-width="15" stroke-dasharray="32 8" d="M0 231H734" />
          <path fill="#143440" d="M746 222H787L813 240H769Z" />
          <path
            stroke="#143440"
            stroke-width="8"
            d="M118 209V256M318 209V256M518 209V256M718 209V256"
          />
          <path fill="#102935" d="M0 251 172 293 363 313H0ZM678 313 1030 235V313Z" />
        </svg>
      </header>
      <section>
        <h1>Zurich → Milan</h1>
        <p>08:30 – 11:47 · Direct · First class</p>
        <footer>
          <b>2 seats · €148</b>
          <button>Reserve seats</button>
          <h2 aria-live="polite" hidden></h2>
        </footer>
      </section>
    </main>
    <script>
      const button = document.querySelector("button");
      const receipt = document.querySelector("h2");
      const mode = document.documentElement.dataset.scenario;
      if (mode === "missing") button.remove();
      button.onclick = async () => {
        button.disabled = true;
        try {
          if (mode === "slow") await new Promise(resolve => setTimeout(resolve, 2500));
          const result = ${standalone ? 'await fetch("/reserve", {method:"POST"})' : "null"};
          receipt.textContent = result ? await result.text() : mode === "sold-out" ? "Train sold out" : "Booking confirmed";
          receipt.classList.toggle("error", result ? !result.ok : mode === "sold-out");
          receipt.hidden = false;
          button.hidden = true;
        } catch {
          button.disabled = false;
          button.textContent = "Try again";
        }
      };
    </script>
  </body>
</html>
`;
}
