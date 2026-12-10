const { MongodbData } = require("../config/mongodb");

let CreateUserTicket = async (req, res) => {
  try {
    let db = await MongodbData();
    let collection = db.collection("supportTickets");

    let { subject, category, message } = req.body;

    if (!subject || !category || !message) {
      return res.status(400).send({
        success: false,
        message: "All fields are required",
      });
    }

    let ticket = {
      subject,
      category,
      message,
      status: "open",
      requester: {
        userId: String(req.user._id),
        name: req.user.username,
        email: req.user.email,
        phone: req.user.phone,
      },
      createdBy: {
        userId: String(req.user._id),
        role: req.user.role,
        name: req.user.username,
        email: req.user.email,
      },
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    let result = await collection.insertOne(ticket);

    if (result.acknowledged) {
      return res.status(201).send({
        success: true,
        message: "Support ticket created successfully",
      });
    }
  } catch (error) {
    console.log("Create User Ticket Error:", error);

    return res.status(500).send({
      success: false,
      message: "Internal server error",
    });
  }
};

let FetchUserTickets = async (req, res) => {
  try {
    let db = await MongodbData();
    let collection = db.collection("supportTickets");

    let tickets = await collection
      .find({
        "createdBy.userId": String(req.user._id),
      })
      .sort({ createdAt: -1 })
      .toArray();

    return res.status(200).send({
      success: true,
      data: tickets,
    });
  } catch (error) {
    console.log("Fetch User Tickets Error:", error);

    return res.status(500).send({
      success: false,
      message: "Internal server error",
    });
  }
};

let CreateAdminTicket = async (req, res) => {
  try {
    let db = await MongodbData();
    let collection = db.collection("supportTickets");

    let {
      subject,
      category,
      message,
      requesterName,
      requesterEmail,
      requesterPhone,
    } = req.body;

    if (
      !subject ||
      !category ||
      !message ||
      !requesterName ||
      !requesterEmail
    ) {
      return res.status(400).send({
        success: false,
        message: "All fields are required",
      });
    }

    let ticket = {
      subject,
      category,
      message,
      status: "open",
      requester: {
        name: requesterName,
        email: requesterEmail,
        phone: requesterPhone,
      },
      createdBy: {
        userId: String(req.user._id),
        role: req.user.role,
        name: req.user.username,
        email: req.user.email,
      },
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    let result = await collection.insertOne(ticket);

    if (result.acknowledged) {
      return res.status(201).send({
        success: true,
        message: "Support ticket created successfully",
      });
    }
  } catch (error) {
    console.log("Create Admin Ticket Error:", error);

    return res.status(500).send({
      success: false,
      message: "Internal server error",
    });
  }
};

let FetchAllSupportTickets = async (req, res) => {
  try {
    let db = await MongodbData();
    let collection = db.collection("supportTickets");

    let tickets = await collection
      .find({})
      .sort({ createdAt: -1 })
      .toArray();

    return res.status(200).send({
      success: true,
      data: tickets,
    });
  } catch (error) {
    console.log("Fetch All Support Tickets Error:", error);

    return res.status(500).send({
      success: false,
      message: "Internal server error",
    });
  }
};

module.exports = {
  CreateUserTicket,
  FetchUserTickets,
  CreateAdminTicket,
  FetchAllSupportTickets,
};