    window.MathJax = {
      startup: { typeset: false },
      loader: { load: ["ui/safe", "a11y/assistive-mml"] },
      tex: {
        inlineMath: [["\\(", "\\)"]],
        displayMath: [["\\[", "\\]"], ["$$", "$$"]],
        processEscapes: true,
      },
      options: {
        menuOptions: { settings: { enrich: false, speech: false, braille: false, assistiveMml: true } },
        safeOptions: {
          allow: { URLs: "safe", classes: "safe", cssIDs: "safe", styles: "safe" },
        },
      },
    };
