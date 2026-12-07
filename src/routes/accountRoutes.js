const express = require('express');
const router = express.Router();
const accountController = require('../controllers/accountController');
const { verifyToken } = require('../middleware/authMiddleware');
const validate = require('../middleware/validate');
const {
  createAccountSchema,
  updateAccountSchema,
  accountIdParamSchema,
} = require('../validations/accounts/accountValidation');

router.use(verifyToken);

router.get('/', accountController.getAccounts);
router.post('/', validate(createAccountSchema), accountController.addAccount);
router.get('/:id', validate(accountIdParamSchema), accountController.getAccountById);
router.put('/:id', validate(updateAccountSchema), accountController.updateAccount);
router.post('/bulk-delete', accountController.bulkDeleteAccounts);
router.delete('/:id', validate(accountIdParamSchema), accountController.deleteAccount);

// Get specific account transaction details by local ID
router.get('/transactions/:txnId', verifyToken, accountController.getAccountTransactionById);

// Get paginated transactions for a specific account
router.get('/:id/transactions', verifyToken, validate(accountIdParamSchema), accountController.getAccountTransactions);

module.exports = router;
