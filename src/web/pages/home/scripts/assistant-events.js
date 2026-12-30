    document.getElementById("chat-form").addEventListener("submit", event => {
      event.preventDefault();
      if (window.SiteAgent) window.SiteAgent.submit(document.getElementById("chat-input"));
      else chatConversation.submit();
    });

    [installAppDialog, document.getElementById("reader-dialog"), externalLinkDialog, resourceDialog, imageDialog].forEach((dialog) => dialog.addEventListener("click", (event) => {
      if (event.target === dialog) dialog.close();
    }));

    initializeContentLocks();
