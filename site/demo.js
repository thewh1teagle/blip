(() => {
  const $ = (id) => document.getElementById(id);
  const acts = $("acts"), reply = $("reply"), done = $("done"), text = $("text"), note = $("note");

  function answer(choice, words = "") {
    $("out").textContent = JSON.stringify({ choice, text: words });
    $("caret").hidden = true;
    $("said").textContent = "Answered: " + (words || choice);
    acts.hidden = reply.hidden = true;
    done.hidden = false;
    $("hint").textContent = "The command got your answer";
    $("again").focus({ preventScroll: true });
  }

  acts.addEventListener("click", (e) => {
    const choice = e.target.dataset.choice;
    if (!choice) return;
    if (choice !== "other") return answer(choice);
    acts.hidden = true;
    reply.hidden = false;
    $("hint").textContent = "Type anything, then send";
    text.focus({ preventScroll: true });
  });

  reply.addEventListener("submit", (e) => {
    e.preventDefault();
    answer("other", text.value.trim());
  });

  $("again").addEventListener("click", () => {
    $("out").textContent = "";
    $("caret").hidden = false;
    text.value = "";
    done.hidden = true;
    acts.hidden = false;
    $("hint").textContent = "Try it: tap an answer";
    // Restart the arrival animation.
    note.style.animation = "none";
    void note.offsetWidth;
    note.style.animation = "";
    acts.querySelector("button").focus({ preventScroll: true });
  });
})();
