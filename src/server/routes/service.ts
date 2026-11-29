import { route } from "@/server/router";
import { handoffDish, serviceBoard } from "@/server/service";

route("GET", "service", "pos.serve", () => serviceBoard());
route("POST", "service/lines/:id/collect", "pos.serve", ({ params, user }) => handoffDish(params.id, "collect", user));
route("POST", "service/lines/:id/serve", "pos.serve", ({ params, user }) => handoffDish(params.id, "serve", user));
route("POST", "service/lines/:id/return", "pos.serve", ({ params, user }) => handoffDish(params.id, "return", user));
