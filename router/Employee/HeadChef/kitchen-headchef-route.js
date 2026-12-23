const express = require("express");
const kitchenouter_employee_headchef = express.Router();
const kitchencontroller = require("../../../controllers/Employee/HeadChef/Kitchen/kitchen-controller");
const aiController = require("../../../controllers/OwnerPanel/AI/ai-controller");
const { requireModule } = require("../../../middlewares/moduleMiddleware");
const roleMiddleware = require("../../../middlewares/roleMiddleware");
const { requireEmployeeSession, requireEmployeeTenantOwnership } = require("../../../middlewares/employeeSessionMiddleware");

kitchenouter_employee_headchef.route("/KitchenOrder/:ownerId/:branchId").get(roleMiddleware, requireEmployeeSession, requireEmployeeTenantOwnership, kitchencontroller.getAllKotOrders);
kitchenouter_employee_headchef.route("/Cheflist/:ownerId/:branchId").get(roleMiddleware, requireEmployeeSession, requireEmployeeTenantOwnership, kitchencontroller.getChefEmployees);
kitchenouter_employee_headchef.route("/UpdateKotStatus/:ownerId/:branchId/:orderId/:kotNo").put(roleMiddleware, requireEmployeeSession, requireEmployeeTenantOwnership, kitchencontroller.updateKotStatus);
kitchenouter_employee_headchef.route("/AssignKot/:ownerId/:branchId/:orderId/:kotNo").put(roleMiddleware, requireEmployeeSession, requireEmployeeTenantOwnership, kitchencontroller.assignKotToChef);
kitchenouter_employee_headchef.route("/AssignItem/:ownerId/:branchId/:orderId/:kotNo/:itemId").put(roleMiddleware, requireEmployeeSession, requireEmployeeTenantOwnership, kitchencontroller.assignItemToChef);
kitchenouter_employee_headchef.route("/AiKdsLoad/:ownerId/:branchId").get(roleMiddleware, requireEmployeeSession, requireEmployeeTenantOwnership, requireModule("aiassistant"), aiController.get_kds_station_load);

module.exports = kitchenouter_employee_headchef;
