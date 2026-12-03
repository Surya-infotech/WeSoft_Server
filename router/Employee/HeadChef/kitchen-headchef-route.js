const express = require("express");
const kitchenouter_employee_headchef = express.Router();
const kitchencontroller = require("../../../controllers/Employee/HeadChef/Kitchen/kitchen-controller");
const roleMiddleware = require("../../../middlewares/roleMiddleware");


kitchenouter_employee_headchef.route("/KitchenOrder/:ownerId/:branchId").get(roleMiddleware, kitchencontroller.getAllKotOrders);
kitchenouter_employee_headchef.route("/Cheflist/:ownerId/:branchId").get(roleMiddleware, kitchencontroller.getChefEmployees);
kitchenouter_employee_headchef.route("/UpdateKotStatus/:ownerId/:branchId/:orderId/:kotNo").put(roleMiddleware, kitchencontroller.updateKotStatus);
kitchenouter_employee_headchef.route('/AssignKot/:ownerId/:branchId/:orderId/:kotNo').put(roleMiddleware, kitchencontroller.assignKotToChef);
kitchenouter_employee_headchef.route('/AssignItem/:ownerId/:branchId/:orderId/:kotNo/:itemId').put(roleMiddleware, kitchencontroller.assignItemToChef);


module.exports = kitchenouter_employee_headchef;