(() => {
  const button = document.getElementById("copy");
  const report = document.getElementById("report");
  if (!button || !report) return;
  button.hidden = false;
  const label = button.textContent;
  const flash = (text) => {
    button.textContent = text;
    setTimeout(() => { button.textContent = label; }, 2000);
  };
  // Not a secure context (an http host other than localhost) or refused:
  // show the report selected, to copy by hand.
  const manual = () => {
    report.classList.add("shown");
    report.focus();
    report.select();
    let copied = false;
    try { copied = document.execCommand("copy"); } catch { copied = false; }
    flash(copied ? "Copied" : "Select all and copy below");
  };
  button.addEventListener("click", () => {
    if (!navigator.clipboard || typeof navigator.clipboard.writeText !== "function") {
      manual();
      return;
    }
    navigator.clipboard.writeText(report.value).then(() => flash("Copied"), manual);
  });
})();
