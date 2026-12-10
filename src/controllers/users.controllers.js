const bcrypt = require("bcrypt");
const { ObjectId } = require("mongodb");
const { MongodbData } = require("../config/mongodb");


let Fetchprofile = async (req, res) => {
  try {
    let user = req.user

    return res.status(200).send({ status: true, message: "user profile fetched successfully.", user })

  } catch (error) {
    console.log(error);

  }
}




const ChangePassword = async (req, res) => {
  try {
    const db = await MongodbData();
    const collection = db.collection("users");

    const userId = req.user._id;

    const { oldPassword, newPassword, confirmPassword } = req.body;

    // 1. Validation
    if (!oldPassword || !newPassword || !confirmPassword) {
      return res.status(400).send({
        success: false,
        message: "All fields are required",
      });
    }

    // 2. new password match check
    if (newPassword !== confirmPassword) {
      return res.status(400).send({
        success: false,
        message: "New password and confirm password not matched",
      });
    }

    // 3. user find
    const user = await collection.findOne({
      _id: new ObjectId(userId),
    });

    if (!user) {
      return res.status(404).send({
        success: false,
        message: "User not found",
      });
    }

    if (user.isActive === false) {
      return res.status(403).send({
        success: false,
        message: "This account is disabled",
      });
    }

    // 4. old password check (IMPORTANT)
    const isMatch = await bcrypt.compare(oldPassword, user.password);

    if (!isMatch) {
      return res.status(400).send({
        success: false,
        message: "Old password is incorrect",
      });
    }

    // 5. same password check
    if (oldPassword === newPassword) {
      return res.status(400).send({
        success: false,
        message: "New password must be different",
      });
    }

    // 6. hash new password
    const hashedPassword = await bcrypt.hash(newPassword, 10);

    // 7. update password
    const credentialVersion =
      typeof user.credentialVersion === "number"
        ? user.credentialVersion
        : 0;
    const updateResult = await collection.updateOne(
      { _id: new ObjectId(userId), password: user.password },
      {
        $set: {
          password: hashedPassword,
          credentialVersion: credentialVersion + 1,
        },
      },
    );
    if (
      updateResult.modifiedCount !== 1 &&
      updateResult.matchedCount !== 1
    ) {
      return res.status(409).send({
        success: false,
        message: "Password changed by another request. Please sign in again.",
      });
    }

    return res.status(200).send({
      success: true,
      message: "Password changed successfully",
    });

  } catch (error) {
    console.log(error);
    return res.status(500).send({
      success: false,
      message: "Internal server error",
    });
  }
};

module.exports = { Fetchprofile, ChangePassword }