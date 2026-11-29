import { route } from "@/server/router";
import { num } from "@/server/coerce";
import { kitchenDisplay, changeKitchenPreparation } from "@/server/kitchen-display";

route("GET","kitchen/board","kds.view",()=>kitchenDisplay());
route("POST","kitchen/preparations/:id/start","kds.ready",({params,body,user})=>changeKitchenPreparation(params.id,"start",num(body,"revision",-1),user));
route("POST","kitchen/preparations/:id/ready","kds.ready",({params,body,user})=>changeKitchenPreparation(params.id,"ready",num(body,"revision",-1),user));
