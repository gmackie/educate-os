/** Forwards Workshop inference requests to the private Pistache relay. */
export default {
  fetch(request, env) {
    if (request.method !== "POST" || new URL(request.url).pathname !== "/v1/responses") {
      return new Response(null, { status: 404 });
    }
    return env.RELAY.fetch("http://pistache/v1/responses", {
      method: "POST",
      headers: {
        authorization: request.headers.get("authorization") ?? "",
        "content-type": "application/json",
      },
      body: request.body,
      redirect: "manual",
    });
  },
};
