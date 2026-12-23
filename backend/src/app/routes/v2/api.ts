import express from 'express';
const router = express.Router();
import * as projectsController from '../../controllers/v1/projectsController';
import * as projectValidation from '../../validations/project';
import * as tenantValidations from '../../validations/tenant';
import * as tenantControllers from '../../controllers/v1/tenantController';
import { authenticationTokenMiddleware } from '../../middleware/authMiddleware';
import { authenticationEmailTokenMiddlewareV2 } from '../../middleware/registerMiddlewareV2';
import { authenticationForgetPasswordMiddleware } from '../../middleware/forgetPasswordMiddleware';
import { requireProductOwner } from '../../middleware/productOwnerMiddleware';
import { requireProjectAdmin } from '../../middleware/projectAdminMiddleware';
import * as loginControllerV2 from '../../controllers/v1/loginControllerV2';
import * as loginValidation from '../../validations/login';
import * as registerValidation from '../../validations/register';
import * as forgetPasswordController from '../../controllers/v1/forgetPasswordController';
import * as forgetPasswordValidation from '../../validations/forgetPassword';
import * as boardController from '../../controllers/v1/boardController';
import * as boardStatusController from '../../controllers/v1/boardStatusController';
import * as boardStatusValidation from '../../validations/boardStatus';
import * as ticketController from '../../controllers/v1/ticketController';
import * as ticketTitleValidationController from '../../controllers/v1/ticketTitleValidationController';
import * as mcpTicketController from '../../controllers/v1/mcpTicketController';
import * as ticketValidation from '../../validations/ticketValidation';
import * as userControllers from '../../controllers/v1/userController';
import * as userValidation from '../../validations/user';
import * as commentControllers from '../../controllers/v1/commentController';
import * as commentValidation from '../../validations/comment';
import * as accountSettingControllers from '../../controllers/v1/accountSettingController';
import * as accountSettingValidation from '../../validations/accountSetting';
import * as shortcutControllers from '../../controllers/v1/shortcutController';
import * as shortcutValidation from '../../validations/shortcut';
import * as labelController from '../../controllers/v1/labelController';
import * as labelValidation from '../../validations/label';
import * as multerMiddleware from '../../middleware/multerMiddleware';
import * as saasMiddlewareV2 from '../../middleware/saasMiddlewareV2';
import * as userPageControllers from '../../controllers/v1/userPageController';
import * as userPageValidation from '../../validations/userPage';
import * as permissionMiddleware from '../../middleware/permissionMiddleware';
import * as memberController from '../../controllers/v1/memberController';
import * as memberValidation from '../../validations/member';
import * as roleController from '../../controllers/v1/roleController';
import * as roleValidation from '../../validations/role';
import * as permissionController from '../../controllers/v1/permissionController';
import * as typeController from '../../controllers/v1/typeController';
import * as contactController from '../../controllers/v1/contactController';
import * as contactValidation from '../../validations/contact';
import * as emailUsController from '../../controllers/v1/emailUsController';
import * as domainController from '../../controllers/v1/domainsController';
import * as activityControllers from '../../controllers/v1/activityController';
import * as dailyScrumControllers from '../../controllers/v1/dailyScrumController';
import * as dailyScrumValidations from '../../validations/dailyScrum';
import * as stripeController from '../../controllers/v1/stripeController';
import * as registerV2Controller from '../../controllers/v1/registerV2Controller';
import * as dashboardController from '../../controllers/v1/dashboardController';
import * as healthCheckController from '../../controllers/v1/healthCheckController';
import * as dashboardValidations from '../../validations/dashboard';
import * as sprintController from '../../controllers/v1/sprintController';
import * as sprintValidation from '../../validations/sprintValidation';
import * as backlogController from '../../controllers/v1/backlogController';
import * as statusesController from '../../controllers/v1/statusController';
import * as statuseValidation from '../../validations/statusValidation';
import * as securityController from '../../controllers/v1/securityController';
import * as retroBoardController from '../../controllers/v1/retroBoardController';
import * as retroItemController from '../../controllers/v1/retroItemController';
import * as epicController from '../../controllers/v1/epicController';
import * as epicValidator from '../../validations/epicValidation';
import * as importController from '../../controllers/v1/importController';
import * as exportController from '../../controllers/v1/exportController';
import * as questionController from '../../controllers/v1/questionController';
import * as questionValidation from '../../validations/questionValidation';
import * as replyController from '../../controllers/v1/replyController';
import * as replyValidation from '../../validations/replyValidation';
import { config } from '../../config/app';
import * as aiController from '../../controllers/v1/aiController';
import * as promptValidation from '../../validations/promptValidation';
import * as promptController from '../../controllers/v1/promptController';
import * as aiChatController from '../../controllers/v1/aiChatController';
import * as aiChatValidation from '../../validations/aiChatValidation';
import * as apiTokenController from '../../controllers/v1/apiTokenController';
import * as apiTokenValidation from '../../validations/apiToken';
import { mcpAuthMiddleware } from '../../middleware/mcpAuthMiddleware';

// MCP
router.post(
  '/tickets/validate-title',
  mcpAuthMiddleware,
  ticketValidation.validateProposedTitle,
  ticketTitleValidationController.validateProposedTitle,
);

router.get(
  '/mcp/tickets/:ticketKey',
  mcpAuthMiddleware,
  ticketValidation.validateTicketKey,
  mcpTicketController.getTicketByKey,
);
router.put(
  '/mcp/tickets/:ticketKey/status',
  mcpAuthMiddleware,
  ticketValidation.validateTicketKey,
  ticketValidation.validateStatus,
  mcpTicketController.updateTicketStatus,
);

// ----------------------- register -------------------------
//apply tenant and register-stepOne-V2
router.get('/healthcheck', healthCheckController.index);
router.get('/domains/exists', domainController.isValidDomain);
router.get('/domains', domainController.index);
if (config.devopsMode) {
  router.get('/envs', healthCheckController.envs);
}
router.get('/security', securityController.index);

router.get('/payment/productsInfo', stripeController.getAllProductsInfo);

router.use(saasMiddlewareV2.saas);
router.post('/register', registerValidation.register, registerV2Controller.register);

//emailVerifyCheck-stepTwo-V2
router.get('/register/:token', authenticationEmailTokenMiddlewareV2, registerV2Controller.verify);

//active account-stepThree-V2
router.put(
  '/register/:token',
  registerValidation.store,
  authenticationEmailTokenMiddlewareV2,
  registerV2Controller.store,
);

router.post('/domains/owner', domainController.getOwnerDomain);

router.get('/', (req: any, res: any) => {
  res.sendStatus(201);
});

router.post('/contacts', contactValidation.store, contactController.store);
router.post('/emailus', contactValidation.contactForm, emailUsController.contactForm);

//TODO: typo error
router.get('/tenants', tenantValidations.index, tenantControllers.index);
router.post('/tenants', tenantValidations.store, tenantControllers.store);
router.get(
  '/tenants/owner',
  tenantValidations.checkTenantOwnership,
  tenantControllers.checkTenantOwnership,
);

// ----------------------- login -------------------------
router.post('/login', loginValidation.login, loginControllerV2.login);
// ----------------------- login -------------------------

router.post(
  '/reset-password',
  forgetPasswordValidation.forgetPasswordApplication,
  forgetPasswordController.forgetPasswordApplication,
);
router.get(
  '/change-password/:token',
  authenticationForgetPasswordMiddleware,
  forgetPasswordController.getUserEmail,
);
router.put(
  '/change-password/:token',
  authenticationForgetPasswordMiddleware,
  forgetPasswordValidation.updateUserPassword,
  forgetPasswordController.updateUserPassword,
);

router.get('/users', userControllers.index);
router.get('/users/:id', userValidation.show, userControllers.show);
router.put('/users/:id', userPageValidation.update, userPageControllers.update);

router.get('/comments/:id', commentControllers.show);
router.post('/comments', commentValidation.store, commentControllers.store);
router.put('/comments/:id', commentValidation.update, commentControllers.update);
router.delete('/comments/:id', commentValidation.remove, commentControllers.destroy);

router.delete('/comments/:id', commentControllers.destroy);

// questions
router.get(
  '/tickets/:ticketId/questions',
  authenticationTokenMiddleware,
  questionValidation.index,
  questionController.index,
);
router.get(
  '/projects/:projectId/questions',
  authenticationTokenMiddleware,
  questionController.getByProject,
);
router.get(
  '/projects/:projectId/questions/po-reply',
  authenticationTokenMiddleware,
  requireProductOwner,
  questionController.getByProject,
);
router.get('/questions/:id', authenticationTokenMiddleware, questionValidation.show, questionController.show);
router.post('/questions', authenticationTokenMiddleware, questionValidation.store, questionController.store);
router.put(
  '/questions/:id',
  authenticationTokenMiddleware,
  questionValidation.update,
  questionController.update,
);
router.delete(
  '/questions/:id',
  authenticationTokenMiddleware,
  questionValidation.destroy,
  questionController.destroy,
);

router.post(
  '/projects/:projectId/questions/send-to-po',
  authenticationTokenMiddleware,
  questionValidation.sendAllToPO,
  questionController.sendAllToPO,
);

// replies
router.get(
  '/questions/:questionId/replies',
  authenticationTokenMiddleware,
  replyValidation.index,
  replyController.index,
);
router.post('/replies', authenticationTokenMiddleware, replyValidation.store, replyController.store);
router.put('/replies/:id', authenticationTokenMiddleware, replyValidation.update, replyController.update);
router.delete('/replies/:id', authenticationTokenMiddleware, replyValidation.destroy, replyController.destroy);

router.get(
  '/tickets/project/:id',
  projectValidation.show,
  authenticationTokenMiddleware,
  ticketController.ticketsByProject,
);

router.get(
  '/tickets/project/:projectId/summary',
  ticketValidation.validateSummary,
  authenticationTokenMiddleware,
  ticketController.getCurrentSprintSummary,
);

router.get(
  '/tickets/project/:projectId/statusSummaryByEpic',
  ticketValidation.validateEpicSummary,
  authenticationTokenMiddleware,
  ticketController.getEpicsStatusSummary,
);

router.get(
  '/tickets/epic/:id',
  epicValidator.show,
  authenticationTokenMiddleware,
  ticketController.ticketsByEpic,
);

router.get('/tickets/:id', ticketValidation.show, ticketController.show);

router.post(
  '/tickets/:id/validate-title',
  authenticationTokenMiddleware,
  ticketValidation.validateTitle,
  ticketTitleValidationController.validateTitle,
);

router.post(
  '/tickets',
  ticketValidation.store,
  authenticationTokenMiddleware,
  ticketController.store,
);

router.post(
  '/tickets/migrate-ranks',
  ticketValidation.migrateRanks,
  authenticationTokenMiddleware,
  ticketController.migrateRanks,
);

router.put(
  '/tickets/:id',
  ticketValidation.update,
  authenticationTokenMiddleware,
  ticketController.update,
);
router.delete(
  '/tickets/:id',
  ticketValidation.remove,
  authenticationTokenMiddleware,
  ticketController.destroy,
);
//TODO: s
router.put(
  '/account/me',
  accountSettingValidation.update,
  authenticationTokenMiddleware,
  accountSettingControllers.update,
);

router.delete(
  '/account/me',
  accountSettingValidation.remove,
  authenticationTokenMiddleware,
  accountSettingControllers.destroy,
);

//TODO: s
router.patch(
  '/account/change-password',
  authenticationTokenMiddleware,
  accountSettingControllers.updatePassword,
);

router.post(
  '/auto-fetch-userInfo',
  authenticationTokenMiddleware,
  loginControllerV2.autoFetchUserInfo,
);

router.get('/projects', authenticationTokenMiddleware, projectsController.index);

router.get(
  '/projects/:id',
  authenticationTokenMiddleware,
  permissionMiddleware.permission('view:projects'),
  projectValidation.show,
  projectsController.show,
);
router.get(
  '/projects/:id/details',
  authenticationTokenMiddleware,
  projectsController.details);

router.put(
  '/projects/:id',
  authenticationTokenMiddleware,
  permissionMiddleware.permission('edit:projects'),
  projectValidation.update,
  projectsController.update,
);
router.post(
  '/projects',
  authenticationTokenMiddleware,
  projectValidation.store,
  projectsController.store,
);
router.delete(
  '/projects/:id',
  authenticationTokenMiddleware,
  permissionMiddleware.permission('delete:projects'),
  projectValidation.remove,
  projectsController.deleteOne,
);
router.post(
  '/projects/:id/api-tokens',
  authenticationTokenMiddleware,
  apiTokenValidation.store,
  requireProjectAdmin,
  apiTokenController.store,
);
router.get(
  '/projects/:id/api-tokens',
  authenticationTokenMiddleware,
  apiTokenValidation.index,
  requireProjectAdmin,
  apiTokenController.index,
);
router.delete(
  '/projects/:id/api-tokens/:tokenId',
  authenticationTokenMiddleware,
  apiTokenValidation.revoke,
  requireProjectAdmin,
  apiTokenController.revoke,
);
//TODO: s
router.post('/projects/:id/shortcuts', shortcutValidation.store, shortcutControllers.store);
router.put(
  '/projects/:projectId/shortcuts/:shortcutId',
  shortcutValidation.update,
  shortcutControllers.update,
);
router.delete(
  '/projects/:projectId/shortcuts/:shortcutId',
  shortcutValidation.remove,
  shortcutControllers.destroy,
);

router.get('/projects/:id/members', memberController.index);
router.put(
  '/projects/:projectId/members/:userId',
  memberValidation.update,
  memberController.update,
);
router.delete(
  '/projects/:projectId/members/:userId',
  memberValidation.remove,
  memberController.destroy,
);
router.post(
  '/projects/:projectId/members/invite',
  memberValidation.invite,
  memberController.inviteOne,
);

// roleV2
router.get('/permissions', permissionController.index);
router.get('/roles', roleController.defaultRoles);
// get all roles from peoject
router.get('/projects/:projectId/roles', roleValidation.getProject, roleController.index);
router.get(
  '/projects/:projectId/roles/:roleId',
  roleValidation.projectAndRole,
  roleController.roleById,
);
// get users assigned to a role, so the delete confirmation can ask for a new role for each of them
router.get(
  '/projects/:projectId/roles/:roleId/members',
  roleValidation.projectAndRole,
  authenticationTokenMiddleware,
  roleController.members,
);
// add new role
router.post(
  '/projects/:projectId/roles',
  roleValidation.getProject,
  authenticationTokenMiddleware,
  roleController.addNewRole,
);
// update role
router.put(
  '/projects/:projectId/roles/:roleId',
  roleValidation.projectAndRole,
  authenticationTokenMiddleware,
  roleController.update,
);
// delete role
router.delete(
  '/projects/:projectId/roles/:roleId',
  roleValidation.projectAndRole,
  authenticationTokenMiddleware,
  roleController.destroy,
);

router.post('/uploads', multerMiddleware.upload.array('photos') as any, (req: any, res: any) => {
  res.status(200).json(req.files);
});

router.get('/types', typeController.index);

router.post('/projects/:projectId/boards/:boardId/statuses',
  authenticationTokenMiddleware,
  permissionMiddleware.permission('edit:boards'),
  boardStatusValidation.store,
  boardStatusController.store,
);

router.put('/projects/:projectId/boards/:boardId/statuses',
  authenticationTokenMiddleware,
  permissionMiddleware.permission('edit:boards'),
  boardStatusValidation.update,
  boardStatusController.update,
);

router.delete('/projects/:projectId/boards/:boardId/statuses/:statusId',
  authenticationTokenMiddleware,
  permissionMiddleware.permission('edit:boards'),
  boardStatusValidation.destroy,
  boardStatusController.destroy,
);

router.get('/board/:boardId', boardController.showBoard);
router.get('/sprints/:sprintId/tickets', boardController.showBoardTickets);
router.get('/sprints/:sprintId/retro', retroBoardController.index);
router.get('/sprints/:sprintId/retro/items', retroItemController.index);
router.post('/sprints/:sprintId/retro/items', retroItemController.store);
router.put('/retro/items/:id', retroItemController.update);
router.delete('/retro/items/:id', retroItemController.destroy);

router.get('/labels', labelController.index);
router.get('/labels/:projectId', labelController.index);
router.get('/projects/:projectId/labels', labelController.index);
router.post(
  '/projects/:projectId/labels',
  authenticationTokenMiddleware,
  permissionMiddleware.permission('edit:settings'),
  labelValidation.storeProjectLabel,
  labelController.store,
);
router.post('/tickets/:ticketId/labels', labelValidation.store, labelController.store);
router.delete(
  '/tickets/:ticketId/labels/:labelId',
  labelValidation.eliminate,
  labelController.remove,
);
router.put('/labels/:id', labelValidation.update, labelController.update);
router.delete('/labels/:id', labelValidation.remove, labelController.destroy);

// backlogs
router.get('/projects/:projectId/backlogs', backlogController.index);

// sprints
router.get('/sprints', sprintController.show);
router.post('/sprints', sprintValidation.store, sprintController.store);
router.put('/sprints/:id', sprintController.update);
router.delete('/sprints/:id', sprintController.destroy);
router.get('/projects/:projectId/sprints/current', sprintController.currentSprint);

// statuses
router.get('/projects/:projectId/statuses', statuseValidation.index, statusesController.index);
router.put('/projects/:projectId/statuses/:id', statuseValidation.update, statusesController.update);

//TODO:
//activities
router.get('/activities/:tid', activityControllers.show);
router.delete('/activities/:id', activityControllers.destroy);

//TODO: s
//dailyScrums
router.get(
  '/projects/:projectId/dailyScrums',
  dailyScrumValidations.show,
  dailyScrumControllers.show,
);
router.post(
  '/projects/:projectId/dailyScrums',
  dailyScrumValidations.store,
  dailyScrumControllers.store,
);
router.patch(
  '/projects/:projectId/dailyScrums/:dailyScrumId',
  dailyScrumValidations.update,
  dailyScrumControllers.update,
);
router.delete(
  '/projects/:projectId/dailyScrums',
  dailyScrumValidations.destroy,
  dailyScrumControllers.destroy,
);

// payment
router.post('/webhook', stripeController.listenStripeWebhook);
router.post('/payment/createCheckoutSession', stripeController.createStripeCheckoutSession);
router.post('/payment/createCustomerPortal', stripeController.createStripeCustomerPortal);
router.get('/payment/isCurrentPlanFree', stripeController.isCurrentPlanFree);
router.get('/payment/isCurrentPlanSubscribed', stripeController.isCurrentPlanSubscribed);
router.get('/payment/currentPlanId', stripeController.getCurrentPlanId);
router.get('/payment/customerId', stripeController.getCustomerId);
router.get('/payment/priceInfo/:priceId', stripeController.getPriceInfoById);
router.get('/payment/subscriptionHistory', stripeController.getSubscriptionHistory);

// epic
router.post('/epics', authenticationTokenMiddleware, epicValidator.store, epicController.store);
router.get(
  '/epics/project/:projectId',
  authenticationTokenMiddleware,
  epicValidator.showEpicByProject,
  epicController.showEpicByProject,
);
router.get('/epics/:id', authenticationTokenMiddleware, epicValidator.show, epicController.show);
router.put('/epics/:id', authenticationTokenMiddleware, epicController.update);
router.delete(
  '/epics/:id',
  authenticationTokenMiddleware,
  epicValidator.destroy,
  epicController.destroy,
);

// csv
//import
router.post(
  '/import-project',
  multerMiddleware.memoryUpload.single('file'),
  importController.importProjectByCsv,
);
router.post(
  '/import-project/large',
  multerMiddleware.diskUpload.single('file'),
  importController.importProjectByCsv,
);
//export
router.get('/export-project/fields', exportController.exportTicketFields);
router.get('/export-project/:projectId/tickets', exportController.exportTicketsCsv);
router.get('/export-project/:projectId/data', exportController.exportProjectData);
router.post(
  '/import-project/data',
  multerMiddleware.jsonFileUpload.single('file'),
  exportController.importProjectData,
);
// dashboard
router.get('/projects/:projectId/dashboards', dashboardValidations.show, dashboardController.show);
// router.get(
//   '/projects/:projectId/dashboards/dailyScrums',
//   dashboardValidations.showDailyScrums,
//   dashboardController.showDailyScrums,
// );
// router.get(
//   '/projects/:projectId/dashboards/reports',
//   dashboardValidations.generatePDF,
//   dashboardController.generatePDF,
// );

router.get('/temp/projects/:projectId/import', projectsController.tempImport);

// Claude Function call
router.post('/ai/optimize', aiController.optimize);
router.post(
  '/projects/:id/ai/chat',
  authenticationTokenMiddleware,
  aiChatValidation.chat,
  aiChatController.chat,
);

// Prompts CRUD API
router.get('/prompts', 
  authenticationTokenMiddleware,
  promptValidation.listPromptsValidation,
  promptController.index,
);

router.get('/prompts/:id', 
  authenticationTokenMiddleware,
  promptValidation.getPromptValidation,
  promptController.show,
);

router.post('/prompts', 
  authenticationTokenMiddleware,
  promptValidation.createPromptValidation,
  promptController.store,
);

router.put('/prompts/:id', 
  authenticationTokenMiddleware,
  promptValidation.updatePromptValidation,
  promptController.update,
);

router.delete('/prompts/:id', 
  authenticationTokenMiddleware,
  promptController.destroy,
);

//code review: Some endpoints may not require saas middleware

export default router;
