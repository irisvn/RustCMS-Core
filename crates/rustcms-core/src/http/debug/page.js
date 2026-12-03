(() => {
  const button = document.getElementById("copy");
  const report = document.getElementById("report");
  if (!button || !report) return;
  button.hidden = false;
  const label = button.textContent;
  const done = (text) => {
    button.textContent = text;
    setTimeout(() => { button.textContent = label; }, 2000);
  };
  button.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(report.value);
      done("Copied");
    } catch {
      // Not a secure context (an http host other than localhost): select and copy.
      report.focus();
      report.select();
      done(document.execCommand("copy") ? "Copied" : "Select and copy below");
    }
  });
})();
