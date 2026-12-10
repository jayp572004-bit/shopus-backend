let bcrypt = require("bcrypt");
let jwt = require("jsonwebtoken");
require("dotenv").config()
let Secrettoken = process.env.JWT_SECRETKEY
const { MongodbData } = require("../config/mongodb");
   

let crypto = require("crypto");
let nodemailer = require("nodemailer");

const isSecureJwtSecret = () =>
    typeof Secrettoken === "string" &&
    Secrettoken.length >= 32 &&
    !/^(?:change[- ]?me|secret|test-secret|jwt_secret)$/i.test(Secrettoken);

const getJwtExpiresIn = () => {
    const configured = process.env.JWT_EXPIRES_IN || "4d";
    return typeof configured === "string" && configured.trim()
        ? configured.trim()
        : "4d";
};



// insert data

let SignUp = async (req, res) => {
    try {
        let db = await MongodbData()
        let collection = db.collection("users")
        let { username, phone, email, password, profile } = req.body;
        if (!username || !phone || !email || !password || !profile) {
            return res.status(400).send({ success: false, message: "All fields are required*." })
        }

        let existingUser = await collection.findOne({ $or: [{ email: email }, { phone: phone }] });

        if (existingUser) {
            return res.status(400).send({
                success: false,
                message: "Email or phone already exists"
            });
        }

        let securePassword = await bcrypt.hash(password, 10)

        let user = {
            username,
            phone,
            email,
            password: securePassword,
            profile,
            role: "user",
            isActive: true,
            credentialVersion: 0,
        }

        let insertdata = await collection.insertOne(user)
        if (insertdata.acknowledged) {
            return res.status(201).send({ success: true, message: "User signup successful" })
        }
    } catch (e) {
        return res.status(500).send({ success: false, message: "internal server error" })
    }
}

let Signin = async (req, res) => {
    try {
        let db = await MongodbData();
        let collection = db.collection("users")

        let { email, password } = req.body;
        if (typeof email !== "string" || typeof password !== "string") {
            return res.status(400).send({
                success: false,
                message: "Email and password are required.",
            });
        }

        let user = await collection.findOne({ email: email })

        if (!user) {
            return res.status(400).send({ success: false, message: "invalid Details" });
        }

        if (user.isActive === false) {
            return res.status(403).send({
                success: false,
                message: "This account is disabled.",
            });
        }

        if (!["user", "seller", "admin"].includes(user.role)) {
            return res.status(403).send({
                success: false,
                message: "This account has an invalid role.",
            });
        }

        let verifyUser = await bcrypt.compare(password, user.password);

        if (!verifyUser) {
            return res.status(400).send({ success: false, message: "invalid Details" });
        }

        if (!isSecureJwtSecret()) {
            return res.status(503).send({
                success: false,
                message: "Authentication is not configured.",
            });
        }

        let token = jwt.sign({
            "_id": user._id.toString(),
            "role": user.role,
            "credentialVersion":
                typeof user.credentialVersion === "number"
                    ? user.credentialVersion
                    : 0,
        }, Secrettoken, {
            algorithm: "HS256",
            expiresIn: getJwtExpiresIn(),
        })

        return res.status(200).send({ success: true, message: "Login Successfuly", token, role: user.role })
    } catch (e) {
        return res.status(500).send({ success: false, message: "internal server error." })
    }
}




let ForgotPassword = async(req, res) => {
    let db;
    let collection;
    let user;
    let updatedPasswordHash;


    try {
        db = await MongodbData();
        collection = db.collection("users");


        let { email } = req.body;


        if (!email) {
            return res.status(400).send({
                success: false,
                message: "Email is required."
            });
        }


        // Check whether the email exists
        user = await collection.findOne({ email: email });


        if (!user) {
            return res.status(404).send({
                success: false,
                message: "Email does not exist."
            });
        }


        // Generate a random password
        let newPassword = crypto.randomBytes(9).toString("base64url");


        // Hash the new password
        updatedPasswordHash = await bcrypt.hash(newPassword, 10);


        // Update the password in MongoDB
        if (user.isActive === false) {
            return res.status(403).send({
                success: false,
                message: "This account is disabled.",
            });
        }

        const credentialVersion =
            typeof user.credentialVersion === "number"
                ? user.credentialVersion
                : 0;
        let updateData = await collection.updateOne(
            { _id: user._id, password: user.password },
            {
                $set: {
                    password: updatedPasswordHash,
                    credentialVersion: credentialVersion + 1,
                },
            },
        );


        if (updateData.modifiedCount !== 1) {
            return res.status(500).send({
                success: false,
                message: "Unable to update password."
            });
        }


        // Configure Gmail transporter
        let transporter = nodemailer.createTransport({
            service: "gmail",
            auth: {
                user: process.env.GMAIL_USER,
                pass: process.env.GMAIL_APP_PASSWORD
            }
        });


        try {
            // Send the new password to the user
            await transporter.sendMail({
                from: `"Your Application" <${process.env.GMAIL_USER}>`,
                to: user.email,
                subject: "Your New Password",
                text: `Hello ${user.username},


Your password has been reset successfully.


Your new password is: ${newPassword}


Please log in using this password and change it immediately.


If you did not request this password reset, contact our support team.


Regards,
Support Team`
            });
        } catch (mailError) {
            // Restore the old password hash if email delivery fails
            await collection.updateOne({
                _id: user._id,
                password: updatedPasswordHash
            }, {
                $set: {
                    password: user.password,
                    credentialVersion:
                        typeof user.credentialVersion === "number"
                            ? user.credentialVersion
                            : 0,
                }
            });


            throw mailError;
        }


        return res.status(200).send({
            success: true,
            message: "New password has been sent to your email."
        });


    } catch (error) {
        console.error("Forgot Password Error:", error.message);


        return res.status(500).send({
            success: false,
            message: "Internal server error."
        });
    }
};





module.exports = { SignUp, Signin , ForgotPassword }